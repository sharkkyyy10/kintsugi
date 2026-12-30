// Thin, safe wrappers over the git command line. No shell: arguments go straight to execFile.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const MAXBUF = 512 * 1024 * 1024;

export function git(root, args, { input, allowFail = false } = {}) {
  const r = spawnSync("git", args, { cwd: root, input, maxBuffer: MAXBUF });
  if (r.status !== 0) {
    if (allowFail) return null;
    throw new Error(`git ${args[0]} failed: ${r.stderr.toString().trim().slice(0, 300)}`);
  }
  return r.stdout;
}

export const gitText = (root, args, opts) => { const b = git(root, args, opts); return b === null ? null : b.toString("utf8"); };

export function isRepo(root) {
  return gitText(root, ["rev-parse", "--is-inside-work-tree"], { allowFail: true })?.trim() === "true";
}

export function repoTop(root) {
  return gitText(root, ["rev-parse", "--show-toplevel"], { allowFail: true })?.trim() || null;
}

/** git's blob id for some content (sha1 of "blob <len>\0<bytes>"). */
export function blobId(content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  return createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}

/** Read many blobs in one process. Returns Map(sha → Buffer). Skips blobs larger than maxBytes. */
export function readBlobs(root, shas, { maxBytes = 512 * 1024 } = {}) {
  const out = new Map();
  const unique = [...new Set(shas)];
  if (!unique.length) return out;
  const check = gitText(root, ["cat-file", "--batch-check"], { input: unique.join("\n") + "\n" });
  const wanted = [];
  for (const line of check.split("\n")) {
    const [sha, type, size] = line.split(" ");
    if (type === "blob" && Number(size) <= maxBytes) wanted.push(sha);
  }
  for (let i = 0; i < wanted.length; i += 2000) {
    const chunk = wanted.slice(i, i + 2000);
    const buf = git(root, ["cat-file", "--batch"], { input: chunk.join("\n") + "\n" });
    let p = 0;
    while (p < buf.length) {
      const nl = buf.indexOf(10, p);
      if (nl < 0) break;
      const [sha, type, size] = buf.slice(p, nl).toString().split(" ");
      const n = Number(size);
      if (type !== "blob") { p = nl + 1; continue; }
      out.set(sha, buf.slice(nl + 1, nl + 1 + n));
      p = nl + 1 + n + 1;
    }
  }
  return out;
}

/** Paths and blob ids of a tree (commit-ish or ":" for the index). */
export function treeEntries(root, rev) {
  const map = new Map();
  if (rev === ":") {
    const out = git(root, ["ls-files", "-s", "-z"]);
    for (const rec of out.toString("utf8").split("\0")) {
      const m = /^(\d+) ([0-9a-f]{40}) (\d)\t(.+)$/.exec(rec);
      if (m && m[3] === "0" && m[1] !== "160000") map.set(m[4], m[2]);
    }
    return map;
  }
  const out = git(root, ["ls-tree", "-r", "-z", "--full-tree", rev], { allowFail: true });
  if (!out) return map;
  for (const rec of out.toString("utf8").split("\0")) {
    const m = /^(\d+) blob ([0-9a-f]{40})\t(.+)$/.exec(rec);
    if (m && m[1] !== "160000") map.set(m[3], m[2]);
  }
  return map;
}

/**
 * First-parent history with file changes, oldest first.
 * Returns {base: sha|null, commits:[{sha, time, author, subject, changes:[{status, path, from?, blob}]}]}
 */
export function firstParentLog(root, { max = 400 } = {}) {
  const fmt = "%x1e%H%x1f%at%x1f%an%x1f%s%x1f%ct%x1f%b%x1d";
  const out = gitText(root, ["log", "--first-parent", "--diff-merges=first-parent", "--reverse", `--max-count=${max}`, `--format=${fmt}`, "--raw", "--no-abbrev", "-M", "-z", "HEAD"], { allowFail: true });
  if (!out) return { base: null, commits: [] };
  const commits = [];
  for (const rec of out.split("\x1e").slice(1)) {
    const headEnd = rec.indexOf("\x1d");
    const head = (headEnd < 0 ? rec : rec.slice(0, headEnd)).split("\x1f");
    const body = headEnd < 0 ? "" : rec.slice(headEnd + 1);
    const changes = [];
    const parts = body.split("\0").filter((x) => x.length);
    for (let i = 0; i < parts.length; i++) {
      const m = /^:(\d+) (\d+) ([0-9a-f]{40}) ([0-9a-f]{40}) ([ACDMRTUX])(\d*)$/.exec(parts[i].trim());
      if (!m) continue;
      const status = m[5];
      if (status === "R" || status === "C") {
        changes.push({ status, from: parts[i + 1], path: parts[i + 2], blob: m[4] });
        i += 2;
      } else {
        changes.push({ status, path: parts[i + 1], blob: m[4] });
        i += 1;
      }
    }
    commits.push({ sha: head[0], time: Number(head[1]) * 1000, author: head[2], subject: (head[3] || "").replace(/\0[\s\S]*$/, ""), landed: Number(head[4]) * 1000, body: (head[5] || "").replace(/\0/g, "").trim(), changes });
  }
  let base = null;
  if (commits.length) base = gitText(root, ["rev-parse", `${commits[0].sha}^`], { allowFail: true })?.trim() || null;
  return { base, commits };
}
