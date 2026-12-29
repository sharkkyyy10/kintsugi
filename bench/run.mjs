#!/usr/bin/env node
// Benchmark: real repositories, three measurements, one JSON + Markdown report.
//
//   1. HEAD flags, scored against labels in bench/labels.json, made by reading each cited file (precision).
//   2. Mutation recall: change one documented value in code/config and see whether the docs
//      that restated it get flagged. Compared with a raw-number baseline (a doc figure is "fine"
//      if the same literal appears in any code or config file), the approach of number auditors.
//   3. History: doc-only numeric fixes made by humans, and whether Kintsugi had flagged the
//      sentence beforehand (and how many days earlier); truth half-life of prose claims.
//
// usage: node bench/run.mjs <corpus-dir> [--repos a,b] [--max-commits N] [--out bench/results]
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Workspace } from "../node/workspace.mjs";
import { isRepo } from "../node/git.mjs";
import { chronofold, halfLife, repairs } from "../node/history.mjs";
import { extractFile } from "../core/extract.mjs";
import { analyze } from "../core/engine.mjs";
import { kaplanMeier, greenwood, aalenJohansen } from "../core/survival.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const corpus = resolve(args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1]?.startsWith("--") !== true) || "corpus");
const outDir = resolve(flag("out", join(HERE, "results")));
const maxCommits = Number(flag("max-commits", 600));
const only = flag("repos", null);
const labels = existsSync(join(HERE, "labels.json")) ? JSON.parse(readFileSync(join(HERE, "labels.json"), "utf8")) : {};

if (!existsSync(corpus)) { console.error(`corpus folder not found: ${corpus} (run bench/fetch-corpus.sh first)`); process.exit(2); }
const repos = readdirSync(corpus).filter((d) => statSync(join(corpus, d)).isDirectory() && (!only || only.split(",").includes(d))).sort();

/** Change the first number in a fact's source text. Returns new text or null. */
function mutate(text, fact) {
  const span = text.slice(fact.start, fact.end);
  const m = /\d+(?:\.\d+)?/.exec(span);
  if (!m) return null;
  const n = Number(m[0]);
  const next = n === 0 ? 7 : Number.isInteger(n) ? n * 2 + 1 : Math.round(n * 2.5 * 100) / 100;
  const start = fact.start + m.index;
  return text.slice(0, start) + String(next) + text.slice(start + m[0].length);
}

const baselineFine = (claim, literals) => {
  const nums = String(claim.raw).match(/\d+(?:\.\d+)?/g) || [];
  return nums.length > 0 && nums.every((x) => literals.has(String(Number(x))));
};

function literalsOf(texts, extracted) {
  const set = new Set();
  for (const ex of extracted) {
    if (ex.type === "markdown" || ex.type === "rst" || ex.type === "tex" || ex.type === "skip") continue;
    for (const m of (texts.get(ex.path) || "").matchAll(/\d+(?:\.\d+)?/g)) set.add(String(Number(m[0])));
  }
  return set;
}

/** Everything measured on one repository: its row and its claims' survival records. */
function measure(name) {
  const subjects = [];
  const root = join(corpus, name);
  const t0 = Date.now();
  const ws = new Workspace(root).load();
  const extracted = ws.extracted();
  const r = analyze(extracted);
  const texts = ws.texts();
  const head = r.diagnostics.filter((d) => d.severity === "error" || d.severity === "warning");
  const lab = labels[name] || {};
  const judged = head.map((d) => ({ key: `${d.path}:${d.line + 1}:${d.code}`, label: lab[`${d.path}:${d.line + 1}:${d.code}`] || null, message: d.message }));
  // baseline at HEAD: doc figures with no literal twin in code/config
  const literals = literalsOf(texts, extracted);
  const docClaims = r.claims.filter((c) => ["doc", "table"].includes(c.cls) && c.kind !== "enum" && c.kind !== "version");
  const baselineHeadFlags = docClaims.filter((c) => !baselineFine(c, literals)).length;
  // mutation recall
  let expected = 0, caught = 0, caughtLoud = 0, falseAlarms = 0, baseCaught = 0, mutations = 0;
  const anchors = r.facts.filter((f) => ["code", "config", "data"].includes(f.cls) && f.kind !== "enum" && f.kind !== "version");
  for (const f of anchors) {
    const dependants = r.claims.filter((c) => c.status === "ok" && c.support && c.support.length === 1 && c.support[0] === f.id && c.cls !== "comment");
    if (!dependants.length || mutations >= 40) continue;
    const text = texts.get(f.path);
    const changed = text && mutate(text, f);
    if (!changed) continue;
    mutations++;
    const ex2 = extracted.map((e) => (e.path === f.path ? extractFile({ path: f.path, text: changed }) : e));
    const r2 = analyze(ex2);
    const before = new Set(r.diagnostics.map((d) => `${d.path}:${d.start}`));
    const flaggedNow = new Set(r2.diagnostics.map((d) => `${d.path}:${d.start}`));
    const loudNow = new Set(r2.diagnostics.filter((d) => d.severity === "error" || d.severity === "warning").map((d) => `${d.path}:${d.start}`));
    for (const c of dependants) {
      expected++;
      if (flaggedNow.has(`${c.path}:${c.numStart}`)) caught++;
      if (loudNow.has(`${c.path}:${c.numStart}`)) caughtLoud++;
      const lit2 = literalsOf(new Map([...texts, [f.path, changed]]), ex2);
      if (!baselineFine(c, lit2)) baseCaught++;
    }
    const dependantKeys = new Set(dependants.map((c) => `${c.path}:${c.numStart}`));
    for (const k of flaggedNow) if (!before.has(k) && !dependantKeys.has(k)) falseAlarms++;
  }
  // history
  let hist = null;
  if (isRepo(root) && maxCommits > 0) {
    const tl = chronofold(root, { max: maxCommits });
    const hl = halfLife(tl);
    subjects.push(...hl.subjects);
    const rp = repairs(tl);
    hist = {
      commits: tl.commits.length, snapshots: tl.snapshots, claims: hl.n, deaths: hl.events, bornWrong: hl.bornWrong,
      medianDays: hl.median, s365: hl.at[365], maxFollowUpDays: Math.round(hl.maxFollowUp),
      docRepairs: rp.length, repairsBound: rp.filter((x) => x.bound).length, repairsFlaggedBefore: rp.filter((x) => x.flaggedBefore).length,
      leadDays: rp.filter((x) => x.leadDays !== null).map((x) => x.leadDays),
    };
  }
  const row = {
    repo: name, seconds: (Date.now() - t0) / 1000,
    files: r.coverage.files, facts: r.coverage.facts, quantitative: r.coverage.quantitative, checked: r.coverage.checked, checkable: r.coverage.checkable,
    flags: head.length, tp: judged.filter((j) => j.label === "tp").length, fp: judged.filter((j) => j.label === "fp").length, unlabeled: judged.filter((j) => !j.label).map((j) => j.key + " " + j.message),
    baselineHeadFlags, mutations, expected, caught, caughtLoud, baseCaught, falseAlarms, history: hist,
  };
  process.stderr.write(`${name}: ${row.flags} flags, ${row.checked}/${row.quantitative} checked, mutation ${caught}/${expected} (baseline ${baseCaught}), ${row.seconds.toFixed(1)}s\n`);
  return { row, subjects };
}

// --one <repo>: measure a single repository and print it as JSON (used by --jobs)
if (flag("one", null)) { process.stdout.write(JSON.stringify(measure(flag("one", null))), () => process.exit(0)); } // exit only once the pipe has the whole record
else {

/** Repositories are independent; --jobs N measures N at a time in child processes. The merge is in name order, so totals do not depend on N. */
async function measureAll(names, jobs) {
  if (!(jobs > 1)) return names.map(measure);
  const { spawn } = await import("node:child_process");
  const out = new Array(names.length);
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const k = next++;
      out[k] = await new Promise((ok, fail) => {
        const child = spawn(process.execPath, [fileURLToPath(import.meta.url), corpus, "--one", names[k], "--max-commits", String(maxCommits)], { stdio: ["ignore", "pipe", "inherit"] });
        let buf = "";
        child.stdout.setEncoding("utf8"); // a character split across two chunks stays whole
        child.stdout.on("data", (d) => (buf += d));
        child.on("close", (code) => (code === 0 ? ok(JSON.parse(buf)) : fail(new Error(`${names[k]} exited ${code}`))));
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, names.length) }, worker));
  return out;
}

const jobs = Number(flag("jobs", 1));
if (!Number.isInteger(jobs) || jobs < 1) { console.error("--jobs needs a positive whole number"); process.exit(2); }
const measured = await measureAll(repos, jobs);
const results = measured.map((m) => m.row);
const pooled = measured.flatMap((m) => m.subjects);

const sum = (k) => results.reduce((a, r) => a + (r[k] || 0), 0);
const H = results.filter((r) => r.history);
const totals = {
  repos: results.length, flags: sum("flags"), tp: sum("tp"), fp: sum("fp"), unlabeled: results.reduce((a, r) => a + r.unlabeled.length, 0),
  precision: sum("tp") + sum("fp") ? sum("tp") / (sum("tp") + sum("fp")) : null,
  quantitative: sum("quantitative"), checked: sum("checked"), checkable: sum("quantitative") ? sum("checked") / sum("quantitative") : 0,
  baselineHeadFlags: sum("baselineHeadFlags"),
  mutationRecall: sum("expected") ? sum("caught") / sum("expected") : null, mutationRecallLoud: sum("expected") ? sum("caughtLoud") / sum("expected") : null, baselineMutationRecall: sum("expected") ? sum("baseCaught") / sum("expected") : null,
  mutationFalseAlarms: sum("falseAlarms"), mutations: sum("mutations"),
  docRepairs: H.reduce((a, r) => a + r.history.docRepairs, 0), repairsBound: H.reduce((a, r) => a + r.history.repairsBound, 0), repairsFlaggedBefore: H.reduce((a, r) => a + r.history.repairsFlaggedBefore, 0),
  claimsObserved: H.reduce((a, r) => a + r.history.claims, 0), deaths: H.reduce((a, r) => a + r.history.deaths, 0),
};
const km = kaplanMeier(pooled);
const aj = aalenJohansen(pooled);
const editsN = pooled.filter((x) => x.cause === "edit").length;
totals.competingRisks = {
  edits: editsN, drifts: pooled.filter((x) => x.cause === "drift").length,
  at: Object.fromEntries([90, 365, 730].map((t) => [t, { naiveDrift: +aj.naive(t).toFixed(4), drift: +aj.at("drift", t).toFixed(4), edit: +aj.at("edit", t).toFixed(4) }])),
};
totals.halfLife = { claims: km.n, deaths: km.events, medianDays: km.median, s365: km.at[365], ci365: pooled.length ? greenwood(pooled, 365) : null, maxFollowUpDays: Math.round(km.maxFollowUp), curve: km.curve.map((p) => ({ t: Math.round(p.t), s: Math.round(p.s * 1000) / 1000 })) };
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "results.json"), JSON.stringify({ generatedAt: new Date().toISOString(), maxCommits, totals, results }, null, 2) + "\n");
const pct = (x) => (x === null || x === undefined ? "n/a" : `${Math.round(x * 1000) / 10}%`);
const md = [
  "# Kintsugi benchmark", "",
  `${totals.repos} repositories · ${totals.flags} errors/warnings at HEAD · precision ${pct(totals.precision)} (${totals.tp} true, ${totals.fp} false, ${totals.unlabeled} unlabelled)`, "",
  `Coverage: ${totals.checked}/${totals.quantitative} quantitative sentences checked (${pct(totals.checkable)}).`, "",
  `Raw-number baseline would flag ${totals.baselineHeadFlags} doc figures at HEAD (no literal twin in code or config).`, "",
  `Mutation recall: ${pct(totals.mutationRecall)} vs baseline ${pct(totals.baselineMutationRecall)} over ${totals.mutations} mutations (${pct(totals.mutationRecallLoud)} as errors or warnings); ${totals.mutationFalseAlarms} collateral flags.`, "",
  `Competing risks (Aalen–Johansen): of ${totals.halfLife?.claims ?? pooled.length} claims, ${editsN} were edited or removed before anything else happened. Real chance a claim has gone false within a year: ${pct(totals.competingRisks.at[365].drift)} (naive 1 − KM says ${pct(totals.competingRisks.at[365].naiveDrift)}); within two years ${pct(totals.competingRisks.at[730].drift)} vs ${pct(totals.competingRisks.at[730].naiveDrift)}.`, "",
  `Truth half-life (pooled): ${totals.halfLife.claims} prose claims followed, ${totals.halfLife.deaths} turned false with their text unchanged; ${totals.halfLife.medianDays === null ? `median not reached in ${totals.halfLife.maxFollowUpDays} days` : `median ${Math.round(totals.halfLife.medianDays)} days`}; still true after a year: ${pct(totals.halfLife.s365)}.`, "",
  `History: ${totals.docRepairs} doc-only numeric fixes by humans; ${totals.repairsBound} were on sentences Kintsugi binds; ${totals.repairsFlaggedBefore} were flagged before the fix.`, "",
  "| repo | facts | checked/quantitative | flags (tp/fp) | baseline flags | mutation | history: claims, deaths, median days |",
  "|---|---|---|---|---|---|---|",
  ...results.map((r) => `| ${r.repo} | ${r.facts} | ${r.checked}/${r.quantitative} | ${r.flags} (${r.tp}/${r.fp}) | ${r.baselineHeadFlags} | ${r.caught}/${r.expected} (base ${r.baseCaught}) | ${r.history ? `${r.history.claims}, ${r.history.deaths}, ${r.history.medianDays === null ? "—" : Math.round(r.history.medianDays)}` : "—"} |`),
  "",
];
writeFileSync(join(outDir, "results.md"), md.join("\n"));
console.log(md.join("\n"));
}
