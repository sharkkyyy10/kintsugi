// A folder (or git snapshot) as a set of files, with extraction cached by content.
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { extractFile, classify } from "../core/extract.mjs";
import { analyze } from "../core/engine.mjs";
import { MAX_BYTES } from "../core/extract.mjs";
import { gitText, isRepo, blobId, treeEntries, readBlobs } from "./git.mjs";

const toPosix = (p) => p.split(sep).join("/");

/** List candidate files: git-aware when possible (tracked + untracked, minus ignored). */
export function listFiles(root) {
  if (isRepo(root)) {
    const out = gitText(root, ["ls-files", "-co", "--exclude-standard", "-z"], { allowFail: true });
    if (out !== null) return out.split("\0").filter(Boolean).filter((p) => existsSync(join(root, p)));
  }
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 12) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const abs = join(dir, e.name);
      const rel = toPosix(relative(root, abs));
      if (e.isDirectory()) {
        if (rel === ".kintsugi") { if (existsSync(join(abs, "rules.md"))) out.push(".kintsugi/rules.md"); continue; }
        if (classify(rel + "/x").type === "skip" && classify(rel + "/x").reason === "dir") continue;
        if (e.name.startsWith(".") && e.name !== ".github") continue;
        walk(abs, depth + 1);
      } else if (e.isFile()) out.push(rel);
    }
  };
  walk(root, 0);
  return out;
}

export class Workspace {
  constructor(root) {
    this.root = root;
    this.files = new Map(); // path → {text, blob}
    this.cache = new Map(); // path\0blob → extracted
    this.overlay = new Map(); // unsaved editor buffers
  }

  load() {
    this.files.clear();
    for (const path of listFiles(this.root)) {
      const c = classify(path);
      if (c.type === "skip") continue;
      let st;
      try { st = statSync(join(this.root, path)); } catch { continue; }
      if (!st.isFile() || st.size > MAX_BYTES) continue;
      const buf = readFileSync(join(this.root, path));
      if (buf.includes(0)) continue;
      this.files.set(path, { text: buf.toString("utf8"), blob: blobId(buf) });
    }
    return this;
  }

  /** Load a git snapshot instead of the working tree ("HEAD", a sha, or ":" for the staged index). */
  loadRev(rev) {
    this.files.clear();
    const entries = [...treeEntries(this.root, rev)].filter(([p]) => classify(p).type !== "skip");
    const blobs = readBlobs(this.root, entries.map(([, b]) => b));
    for (const [path, blob] of entries) {
      const buf = blobs.get(blob);
      if (!buf || buf.includes(0)) continue;
      this.files.set(path, { text: buf.toString("utf8"), blob });
    }
    return this;
  }

  set(path, text) {
    if (text === null) { this.overlay.delete(path); return; }
    this.overlay.set(path, { text, blob: blobId(text) });
  }

  texts() {
    const m = new Map();
    for (const [p, f] of this.files) m.set(p, f.text);
    for (const [p, f] of this.overlay) m.set(p, f.text);
    return m;
  }

  blobs() {
    const m = new Map();
    for (const [p, f] of this.files) m.set(p, f.blob);
    for (const [p, f] of this.overlay) m.set(p, f.blob);
    return m;
  }

  extracted() {
    const out = [];
    const all = new Map(this.files);
    for (const [p, f] of this.overlay) all.set(p, f);
    for (const [path, f] of all) {
      const key = `${path}\u0000${f.blob}`;
      let ex = this.cache.get(key);
      if (!ex) { ex = extractFile({ path, text: f.text }); this.cache.set(key, ex); }
      out.push(ex);
    }
    return out;
  }

  analyze(options) { return analyze(this.extracted(), options); }
}
