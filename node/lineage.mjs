// Lineage: links proved by history instead of by name.
// When one commit changes the same figure, from the same old value to the same new one, in a doc line and in a
// code line, that commit shows they are about one thing. If both lines are still in the project and
// one of them still holds that value while the other moved on, it was left behind. No name, unit or model is involved.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { gitText } from "./git.mjs";

const DOC = /\.(?:md|mdx|rst|adoc)$/i;
const DOC_EXT = ["md", "mdx", "rst", "adoc"];
const CODE_EXT = ["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "go", "rs", "java", "rb", "php", "c", "h", "cc", "cpp", "cs", "kt", "yml", "yaml", "toml", "json", "ini"];
const SKIP = /(?:^|\/)(?:node_modules|vendor|third_party|dist|build|tests?|__tests__|spec|fixtures|testdata|examples?|locales?|\.github)\/|lock|CHANGE|HISTORY|RELEASE|NEWS|package\.json|version|\.min\./i;
const NUM = /(?<![\w.])\d[\d_,]*(?:\.\d+)?(?!\w*\.\d)/g;
const MAX_BLOCK = 20, MAX_LINE = 600;

const figures = (line) => (line.match(NUM) || []).map((n) => n.replace(/[_,]/g, ""));
const shape = (line) => line.replace(NUM, "#");

/** The one figure that differs between two versions of a line, or null when anything else changed too. */
export function swapped(was, now) {
  if (was.length > MAX_LINE || shape(was) !== shape(now)) return null;
  const a = figures(was), b = figures(now), at = a.flatMap((v, i) => (v === b[i] ? [] : [i]));
  return at.length === 1 ? { index: at[0], from: a[at[0]], to: b[at[0]] } : null;
}

/** Every doc line and code line that one commit moved together, with exactly one code partner. */
export function movedTogether(root, { max = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn("git", ["-C", root, "log", "--no-merges", "--no-renames", "--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "-p", "-U0", "-n", String(max), "--format=%x01%H %ct", "--", ...DOC_EXT.concat(CODE_EXT).map((e) => `*.${e}`)], { stdio: ["ignore", "pipe", "ignore"] });
    const pairs = [];
    let commit = "", time = 0, file = "", inHunk = false, docs = [], codes = [], minus = [], plus = [];
    const endHunk = () => {
      if (file && !SKIP.test(file) && minus.length === plus.length && minus.length <= MAX_BLOCK) minus.forEach((was, i) => {
        const s = swapped(was, plus[i]);
        if (s) (DOC.test(file) ? docs : codes).push({ file, text: plus[i], ...s });
      });
      minus = []; plus = [];
    };
    const endCommit = () => {
      endHunk();
      for (const doc of docs) {
        const same = codes.filter((k) => k.from === doc.from && k.to === doc.to);
        if (same.length === 1) pairs.push({ commit, time, doc, code: same[0] });
      }
      docs = []; codes = [];
    };
    createInterface({ input: p.stdout }).on("line", (l) => {
      if (l[0] === "\x01") { endCommit(); const [h, t] = l.slice(1).split(" "); commit = h; time = Number(t); file = ""; inHunk = false; }
      else if (l.startsWith("diff --git ")) { endHunk(); file = ""; inHunk = false; }
      else if (l.startsWith("@@")) { endHunk(); inHunk = true; }
      else if (!inHunk) { if (l.startsWith("+++ b/")) file = l.slice(6).replace(/\t$/, ""); }
      else if (l[0] === "-") minus.push(l.slice(1));
      else if (l[0] === "+") plus.push(l.slice(1));
    }).on("close", () => { endCommit(); resolve(pairs); });
    p.on("error", reject);
  });
}

/** Pairs that history tied together and that are both still in the project: how many agree, and which came apart. */
export async function lineage(root, opts) {
  const cache = new Map(), seen = new Set(), apart = [];
  const linesOf = (file) => { if (!cache.has(file)) cache.set(file, (gitText(root, ["show", `HEAD:${file}`], { allowFail: true }) || "").split(/\r?\n/)); return cache.get(file); };
  const today = (x) => { const want = shape(x.text.replace(/\r$/, "")), at = linesOf(x.file).flatMap((l, i) => (shape(l) === want ? [i] : [])); return at.length === 1 ? { path: x.file, line: at[0], text: linesOf(x.file)[at[0]].trim(), value: figures(linesOf(x.file)[at[0]])[x.index] } : null; };
  let alive = 0, agree = 0;
  for (const p of await movedTogether(root, opts)) { // newest first: the latest tie speaks for the pair
    const id = [p.doc.file, shape(p.doc.text), p.doc.index, p.code.file, shape(p.code.text), p.code.index].join("\0");
    if (seen.has(id)) continue;
    seen.add(id);
    const doc = today(p.doc), code = today(p.code);
    if (!doc || !code) continue;
    alive++;
    if (doc.value === code.value) { agree++; continue; }
    const behind = doc.value === p.doc.to ? "doc" : code.value === p.doc.to ? "code" : null;
    if (behind) apart.push({ behind, doc, code, tied: { commit: p.commit, time: p.time, value: p.doc.to } }); // both moved on, to different values: the tie was a coincidence
  }
  return { alive, agree, apart };
}
