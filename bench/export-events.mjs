#!/usr/bin/env node
// Replays history once per repository and stores what every prose claim went through, so that the
// survival analysis and the event labels can be redone without replaying anything.
//
// usage: node bench/export-events.mjs <corpus-dir> --out <dir> [--jobs N] [--max-commits 2000] [--repos a,b]
// Writes <dir>/<repo>.json.gz and skips repositories already there.
import { spawn } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync, renameSync, mkdirSync, existsSync, statSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chronofold, repairs } from "../node/history.mjs";
import { gitText, isRepo } from "../node/git.mjs";

/** A stored timeline in the shape chronofold returns. */
export function loadTimeline(file) {
  const j = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8"));
  return { ...j, events: new Map(j.events) };
}

function store(corpus, name, out, max) {
  const root = join(corpus, name), t0 = Date.now();
  const tl = chronofold(root, { max });
  const events = [...tl.events].filter(([, evs]) => evs.some((e) => e.anchors?.length || e.others?.length || e.state === "flagged"));
  const rp = repairs(tl);
  const data = {
    repo: name, head: gitText(root, ["rev-parse", "HEAD"]).trim(), prose: [...tl.events.values()].filter((e) => !["comment", "frontmatter", "field"].includes(e[0].cls)).length,
    repairs: { all: rp.length, bound: rp.filter((x) => x.bound).length, flaggedBefore: rp.filter((x) => x.flaggedBefore).length },
    commits: tl.commits.map((c) => ({ sha: c.sha, time: c.time, landed: c.landed, author: c.author, subject: c.subject.slice(0, 160) })),
    events: events.map(([id, evs]) => [id, evs.map(({ sig, ...e }) => e)]),
  };
  const file = join(out, `${name}.json.gz`);
  writeFileSync(`${file}.part`, gzipSync(JSON.stringify(data)));
  renameSync(`${file}.part`, file);
  console.log(`${name} ${tl.commits.length} commits, ${events.length} claims, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), flag = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
  const corpus = resolve(args[0] || "corpus"), out = resolve(flag("out", "events")), max = Number(flag("max-commits", 2000)), one = flag("one", null);
  mkdirSync(out, { recursive: true });
  if (one) store(corpus, one, out, max);
  else {
    const only = flag("repos", null)?.split(",");
    const size = (d) => { try { return readdirSync(join(corpus, d, ".git", "objects", "pack")).reduce((s, f) => s + statSync(join(corpus, d, ".git", "objects", "pack", f)).size, 0); } catch { return 0; } };
    const names = readdirSync(corpus).filter((d) => isRepo(join(corpus, d)) && (!only || only.includes(d)) && !existsSync(join(out, `${d}.json.gz`))).map((d) => [size(d), d]).sort((a, b) => b[0] - a[0]).map((x) => x[1]); // largest first, so the last ones to finish are small
    let failed = 0;
    await Promise.all(Array.from({ length: Number(flag("jobs", 1)) }, async () => {
      while (names.length) {
        const n = names.shift();
        const code = await new Promise((ok) => spawn(process.execPath, ["--max-old-space-size=9000", fileURLToPath(import.meta.url), corpus, "--one", n, "--out", out, "--max-commits", String(max)], { stdio: ["ignore", "inherit", "inherit"] }).on("close", ok));
        if (code !== 0) { failed++; console.log(`FAILED ${n} (${code})`); }
      }
    }));
    console.log(`finished, ${failed} failed`);
    process.exitCode = failed ? 1 : 0;
  }
}
