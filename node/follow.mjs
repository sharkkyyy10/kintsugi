// Following a prose claim through the code value that made it true.
//
// A claim is born when a value in code, config, data or a manifest supports it and that value belongs to
// it: same package, or the document names the file. It drifts only when that same setting still
// exists and its own number changed so that it no longer supports the sentence. Everything else that can happen
// has its own name, because none of it is value drift.

const DAY = 86400000;
const HOME_FILE = /(?:^|\/)(?:package\.json|pyproject\.toml|setup\.py|setup\.cfg|Cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?|composer\.json|Chart\.yaml|SKILL\.md|[^/]+\.(?:gemspec|csproj|nuspec))$/;
const FILE_TOKEN = /(?:[\w@.~-]+\/)+[\w@.~-]*|[\w-]+(?:\.[\w-]+)*\.(?:[cm]?[jt]sx?|py|go|rs|java|rb|php|c|h|cc|cpp|cs|kt|swift|ya?ml|toml|json|ini)\b/g;
const COMMON_FILE = /^(?:index|main|mod|lib|config|package|setup|pyproject|cargo|chart|values|settings|constants|utils|types|options|defaults|__init__)\.[\w.]+$/i; // names many folders share

/** Folders that are a package of their own, kept up to date while history is replayed. */
export class Homes {
  constructor() { this.count = new Map(); this.cache = new Map(); }
  add(path, by = 1) {
    if (!HOME_FILE.test(path)) return;
    const d = dirOf(path), n = (this.count.get(d) || 0) + by;
    if (n > 0) this.count.set(d, n); else this.count.delete(d);
    this.cache.clear();
  }
  of(path) {
    const start = dirOf(path);
    if (this.cache.has(start)) return this.cache.get(start);
    let d = start;
    while (d && !this.count.has(d)) d = dirOf(d);
    this.cache.set(start, d);
    return d;
  }
}
const dirOf = (p) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

/** Every file or folder a document mentions. */
export function pathsNamed(text) {
  const out = new Set();
  for (const m of text.matchAll(FILE_TOKEN)) out.add(m[0].replace(/^(?:\.{1,2}\/)+/, "").replace(/[/.]+$/, ""));
  return out;
}

/** Why a code value may speak for a document: "package", "named", or null (nothing ties them). */
export function linkBetween(docPath, codePath, homes, named) {
  const home = homes.of(codePath);
  if (homes.of(docPath) === home) return "package";
  for (const t of named) {
    if (!t) continue;
    if (codePath === t || (codePath.endsWith(`/${t}`) && (t.includes("/") || !COMMON_FILE.test(t)))) return "named";
    if (home && t.includes("/") && (home === t || home.startsWith(`${t}/`) || t.startsWith(`${home}/`) && codePath.startsWith(`${t}/`))) return "named";
  }
  return null;
}

// Sentences whose truth is tied to a moment, a release or another product: a later change does not make them false.
const DATED = /\b(?:as of|since|starting with|from)\s+(?:version\s+)?v?\d+(?:\.\d+)+\b|\bat the time\b/i; // "As of v10.0.0, Mocha requires Node.js v14.0.0", "From 0.6.7 onward, Go 1.13+"
const RELEASE = /\b(?!(?:python|pypy|cpython|node|node\.js|go|golang|rust|ruby|php|java|deno|bun)\b)[\w-]+\s+v?\d+\.\d+(?:\.\d+)?\s+(?:will\s+)?(?:supports?|requires?)\b/i; // "redis-py 6.2.0 will support Python 3.9+"
const ASIDE = /\bnot officially supported\b|\w\((?:node(?:\.js)?|go|python)\s*v?\d/i; // "BroadcastChannel(Node v18+)"

/** Does the sentence say how things are now, so that a later change can make it false? */
export const statesPresent = (sentence) => !(DATED.test(sentence) || RELEASE.test(sentence) || ASIDE.test(sentence));

const changed = (a, b) => (/\d/.test(a.raw) || /\d/.test(b.raw) ? numbers(a.raw) !== numbers(b.raw) : a.raw !== b.raw);
const numbers = (raw) => (String(raw).match(/\d[\d_]*(?:\.\d+)?/g) || []).map((x) => x.replace(/_/g, "")).join(" ");
const landed = (commits, i) => { const c = commits[Math.max(0, i)]; return c ? c.landed ?? c.time : 0; };

/**
 * Lives of every prose claim. One record per life:
 * {id, path, line, sentence, raw, cls, kind, qkey, link, from, to, days, cause, before, after, disagree}
 * cause: "drift"     the supporting value changed under the sentence
 *        "edit"      the sentence was edited or removed first
 *        "unit"      the source still has the same number, or it is still right in another plausible unit: a reading, not a change
 *        "gone"      the setting was removed or renamed
 *        "ambiguous" several values share that name in that file, so the change cannot be pinned
 *        null        still true at the end
 * disagree: index of the first commit where other documents contradicted it while the code still agreed, or null.
 */
export function lives(tl, { linked = true } = {}) {
  const out = [], last = tl.commits.length - 1;
  for (const [id, evs] of tl.events) {
    if (["comment", "frontmatter", "field"].includes(evs.find((e) => e.cls)?.cls)) continue;
    let life = null;
    // once a setting has spoken for the sentence it stays tied to it, even if its folder becomes a package later
    const good = (e) => (e.anchors || []).filter((a) => a.ok && a.n === 1 && (a.link || !linked || life?.by.has(a.k)));
    const end = (i, cause, extra = {}) => {
      out.push({ ...life, to: i, days: Math.max(0, (landed(tl.commits, i) - landed(tl.commits, life.from)) / DAY), cause, ...extra });
      life = null;
    };
    const begin = (e) => {
      const g = good(e);
      if (e.state === "absent" || !g.length || !statesPresent(e.sentence)) return;
      life = { id, path: e.path, line: e.line, sentence: e.sentence, raw: e.raw, cls: e.cls, kind: e.kind, qkey: e.qkey, link: g.some((a) => a.link === "package") ? "package" : g[0].link, from: e.i, by: new Map(g.map((a) => [a.k, a])), disagree: null };
    };
    for (const e of evs) {
      if (!life) { begin(e); continue; }
      if (e.state === "absent" || e.raw !== life.raw) { end(e.i, "edit"); begin(e); continue; }
      const now = new Map((e.anchors || []).map((a) => [a.k, a])), g = good(e);
      if (g.length) { // still true against code, by the first value or by one that took over
        if (e.state === "flagged" && life.disagree === null) life.disagree = e.i;
        for (const a of g) life.by.set(a.k, a);
        for (const k of life.by.keys()) if (!now.get(k)?.ok) life.by.delete(k);
        continue;
      }
      const was = [...life.by.values()];
      const moved = was.map((a) => ({ before: a, after: now.get(a.k) || null }));
      const same = moved.find((m) => m.after && m.after.n === 1 && !m.after.ok && !m.after.any && changed(m.before, m.after));
      if (same) end(e.i, "drift", { before: same.before, after: same.after });
      else if (moved.some((m) => m.after && m.after.n === 1)) { const m = moved.find((x) => x.after && x.after.n === 1); end(e.i, "unit", { before: m.before, after: m.after }); }
      else if (moved.some((m) => m.after)) end(e.i, "ambiguous", { before: was[0], after: moved.find((m) => m.after).after });
      else end(e.i, "gone", { before: was[0], after: null });
    }
    if (life) end(last, null);
  }
  for (const l of out) delete l.by;
  return out;
}

/** What became of a drifted sentence: {end: "corrected"|"edited"|"removed"|"code went back"|"still wrong", at, days}. */
export function afterDrift(tl, life) {
  const last = tl.commits.length - 1, days = (i) => Math.max(0, (landed(tl.commits, i) - landed(tl.commits, life.to)) / DAY);
  for (const e of tl.events.get(life.id) || []) {
    if (e.i <= life.to) continue;
    if (e.state === "absent") return { end: "removed", at: e.i, days: days(e.i) };
    const right = (e.anchors || []).some((a) => a.k === life.after.k && a.ok);
    if (e.raw !== life.raw) return { end: right || (e.anchors || []).some((a) => a.ok && a.link) ? "corrected" : "edited", at: e.i, days: days(e.i) };
    if (right) return { end: "code went back", at: e.i, days: days(e.i) };
  }
  return { end: "still wrong", at: null, days: days(last) };
}

/** Claims with no code value behind them that agreed with other documents and then did not. */
export function documentDisputes(tl, followed) {
  const byId = new Set(followed.map((l) => l.id));
  let onlyDocs = 0;
  for (const [id, evs] of tl.events) {
    if (byId.has(id) || ["comment", "frontmatter", "field"].includes(evs.find((e) => e.cls)?.cls)) continue;
    if (evs.some((e, k) => k && e.state === "flagged" && e.others?.length && !(e.anchors || []).length && evs[k - 1].state === "ok")) onlyDocs++;
  }
  return { whileCodeAgreed: followed.filter((l) => l.disagree !== null).length, onlyDocs };
}
