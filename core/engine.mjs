// The engine: bind claims to quantities, decide, explain, repair. Pure.

import { keyTokens, canon, isStop, sameName, coreName } from "./text.mjs";
import { formatQuantity, formatVersion, tidy, VERSION_INF, lookupUnit } from "./units.mjs";
import { overlaps, culprits, enumCulprits, negativeCycle, posterior } from "./solve.mjs";
import { CODE_EXT } from "./extract-code.mjs";
import { variables, dimension, decideRule, dimText } from "./interval.mjs";

const HEADS = new Set(["ttl", "timeout", "interval", "delay", "retry", "port", "size", "worker", "connection", "concurrency", "memory", "latency", "budget", "deadline", "threshold", "capacity", "quota", "backoff", "duration", "window", "replica", "batch", "buffer", "pool", "rate", "max", "min", "length", "depth", "age"]);
/** Dimension words a sentence may leave out when its unit already says it: "uploads are limited to 10 MB". */
const OPTIONAL_BY_KIND = { data: ["size", "byte"], time: ["duration", "time", "period"], number: ["count"], rate: ["rate"] };
const ROLE_CUE = new Set(["max", "min", "limit"]);
const COUNT_NOUNS = new Set(["time", "times", "attempt", "try", "tries", "retry", "item", "entry", "instance"]);
/** Figures before these nouns count things; the quantity of that name is a label ("expose 2 ports"). */
const OTHER_DEFAULT = /^\W*(?!(?:The|A|An|Our|Its|This|That|These|Your|His|Her|Their|By|Set|For|Per|Use|With|Any|All|In|On|At|As|From|To|Each|Every|No)\b)[A-Z][a-z]+ default\b/;
const PREPOSITIONS = new Set(["by", "or", "and", "of", "for", "to", "in", "on", "at", "as", "if", "than", "per", "from", "with"]);
const LABEL_NOUNS = new Set(["port", "line", "rule", "step", "offset", "index", "priority", "level"]);
const PROJECT_PAGE = /(^|\/)(readme|install|installation|getting[-_]?started|quick[-_]?start|setup|index|introduction|overview|configuration|usage|config)(?:[._-][a-z]{2}(?:[-_][a-z]{2})?)?(?:\.[^/.]+)?$/i; // README.md, README.zh-CN.md; not config-loader.md
const ANCHOR_CLASSES = new Set(["code", "config", "data", "manifest"]);
const CLASS_LABEL = { answer: "answer", code: "code", config: "config", data: "data", manifest: "manifest", doc: "docs", note: "note", comment: "comment", frontmatter: "frontmatter", field: "field", table: "docs table" };

export const qkeyOf = (tokens) => [...tokens].sort().join("+");

function kindsCompatible(claim, qkind) {
  if (!qkind) return true;
  if (claim.kind === qkind) return true;
  return false;
}

/** All readings of a fact or claim as intervals: [{lo, hi, scale}] */
function readings(x) {
  if (x.kind === "enum") return [];
  const scales = x.scales && x.scales.length ? (x.scaleChosen !== undefined ? [x.scaleChosen] : x.scales) : [1];
  return scales.map((s) => ({ lo: x.lo * s, hi: x.hi * s, strictLo: x.strictLo, strictHi: x.strictHi, scale: s }));
}

const bare = (x) => { const t = String(x.raw ?? "").trim(); return /^\d[\d_,]*(?:\.\d+)?$/.test(t) ? Number(t.replace(/[_,]/g, "")) : null; };

/** `rq.timeouts.UnixSignalDeathPenalty` and `UnixSignalDeathPenalty` name one class. */
function sameEnum(a, b) {
  const x = String(a).toLowerCase(), y = String(b).toLowerCase();
  if (x === y) return true;
  const last = (s) => s.split(".").pop();
  const qualified = /^[a-z_]\w*(?:\.[a-z_]\w*)*$/;
  if (!qualified.test(x) || !qualified.test(y) || last(x) !== last(y)) return false;
  return x.includes(".") !== y.includes(".") || x.split(".")[0] === y.split(".")[0]; // rq.Worker = rq.worker.Worker; pkg_a.Timeout ≠ pkg_b.Timeout
}

function supports(fact, claim) {
  if (fact.kind === "enum" || claim.kind === "enum") return fact.kind === claim.kind && sameEnum(fact.value, claim.value);
  for (const a of readings(fact)) for (const b of readings(claim)) if (overlaps(a, b)) return true;
  // the same bare number on both sides restates the setting, whatever unit either side was read in
  // "5 Gb" beside 5e9 bytes: a lowercase b in prose rarely means bits
  if (claim.unit && /^[KMG]b$/.test(claim.unit.alias || "")) {
    const p = { K: 1, M: 2, G: 3 }[claim.unit.alias[0]], dec = 1000 ** p, bin = 1024 ** p, n = claim.value;
    const k = (f) => (x) => (Number.isFinite(x) ? x * 8 * f : x); // claim.lo/hi are bits read as bytes; ×8 reads them as bytes, ×bin/dec as binary bytes
    const asBytes = [1, bin / dec].map((f) => ({ lo: k(f)(claim.lo), hi: k(f)(claim.hi), strictLo: claim.strictLo, strictHi: claim.strictHi }));
    if (Number.isFinite(n) && Number.isFinite(dec) && readings(fact).some((a) => asBytes.some((b) => overlaps(a, b)))) return true;
  }
  if (claim.rel === "=" && claim.kind !== "version" && fact.lo === fact.hi && !fact.strictLo && !fact.strictHi && bare(fact) !== null && bare(fact) === bare(claim)) return true;
  return false;
}

function intervalOf(x) {
  const r = readings(x)[0];
  return r ? { lo: r.lo, hi: r.hi, strictLo: r.strictLo, strictHi: r.strictHi } : null;
}

/** Display a fact or claim value. */
export function show(x) {
  if (x.kind === "enum") return `\`${x.value}\``;
  if (x.kind === "version") return x.versionRole === "used" || x.lo === x.hi ? formatVersion(x.lo) + (x.hi - x.lo >= 999 ? ".x" : "") : `${formatVersion(x.lo)}`;
  const r = readings(x)[0];
  if (!r) return String(x.raw);
  const v = Number.isFinite(r.lo) && Number.isFinite(r.hi) ? (x.unit && x.unit.alt ? r.lo : (r.lo + r.hi) / 2) : Number.isFinite(r.lo) ? r.lo : r.hi;
  const base = formatQuantity(v, x.kind, x.unit);
  const relWord = x.rel === "<=" ? "at most " : x.rel === "<" ? "under " : x.rel === ">=" ? "at least " : x.rel === ">" ? "over " : "";
  return relWord + base;
}

function where(x) { return `${x.path}:${x.line + 1}`; }

// ------------------------------------------------------------ binding

/**
 * A default whose name does not look like a quantity ("assign", "strategy", "foo_bar") is kept only when a
 * doc names it: in backticks, as a table key, or as a list item's subject. Otherwise it is noise.
 */
function keepNamedWeakFacts(files) {
  const named = new Set();
  for (const f of files) for (const c of f.claims) {
    for (const k of [c.explicitKey, ...(c.ticks || []).filter((t) => !t.plain).map((t) => t.name)]) if (k && !String(k).startsWith("runtime.")) {
      named.add(coreName(k).join("_")); named.add(coreName(String(k).split(".").pop()).join("_"));
    }
  }
  for (const f of files) f.facts = f.facts.filter((x) => !x.weak || named.has(coreName(x.key).join("_")) || named.has(coreName(String(x.key).split(".").pop()).join("_")));
}

function buildQuantities(files) {
  keepNamedWeakFacts(files);
  const Q = new Map();
  const get = (qkey, tokens) => {
    if (!Q.has(qkey)) Q.set(qkey, { qkey, tokens: [...tokens].sort(), names: new Set(), facts: [], claims: [], role: null, kinds: new Set(), declared: false });
    return Q.get(qkey);
  };
  for (const f of files) for (const fact of f.facts) {
    const qkey = fact.qkey || qkeyOf(fact.tokens);
    const q = get(qkey, fact.tokens);
    q.names.add(fact.key);
    q.facts.push(fact);
    q.kinds.add(fact.kind);
    if (fact.role) q.role = fact.role;
    fact.qkey = qkey;
  }
  // unique-superset merge: SESSION_TTL ≈ auth.session.ttl
  const keys = [...Q.keys()];
  const parent = new Map(keys.map((k) => [k, k]));
  const find = (k) => (parent.get(k) === k ? k : find(parent.get(k)));
  for (const k of keys) {
    const q = Q.get(k);
    if (q.tokens.length < 2 || k.startsWith("runtime.")) continue;
    const supers = keys.filter((o) => o !== k && !o.startsWith("runtime.") && Q.get(o).tokens.length > q.tokens.length && q.tokens.every((t) => Q.get(o).tokens.includes(t)) && [...Q.get(o).kinds].some((x) => q.kinds.has(x)));
    if (supers.length === 1) parent.set(find(supers[0]), find(k));
  }
  for (const k of keys) {
    const root = find(k);
    if (root === k) continue;
    const a = Q.get(root), b = Q.get(k);
    for (const n of b.names) a.names.add(n);
    for (const f of b.facts) { a.facts.push(f); f.qkey = root; }
    for (const x of b.kinds) a.kinds.add(x);
    a.role = a.role || b.role;
    a.aliases = [...(a.aliases || []), k];
    Q.delete(k);
  }
  return Q;
}

function qKind(q) {
  if (q.kinds.size === 1) return [...q.kinds][0];
  if (q.kinds.size > 1) return [...q.kinds].find((k) => k !== "number" && k !== "enum") || [...q.kinds][0];
  return null;
}

function distance(claim, tokens) {
  if (claim.mentionPos === undefined || !claim.toks) return 0;
  let total = 0;
  for (const t of tokens) {
    let best = Infinity;
    claim.toks.forEach((x, i) => { if (x === t) best = Math.min(best, Math.abs(i - claim.mentionPos + 0.5)); });
    total += best;
  }
  return total;
}

const ENGLISH = /\b(the|is|are|after|of|to|for|and|in|be|by|with|at)\b/gi;
function englishish(s) {
  if (!s) return false;
  const letters = (s.match(/\p{L}/gu) || []).length;
  const ascii = (s.match(/[A-Za-z]/g) || []).length;
  return letters > 0 && ascii / letters > 0.9 && (s.match(ENGLISH) || []).length >= 2;
}

function implicitKey(claim) {
  if (!claim.toks || claim.mentionPos === undefined || claim.kind === "enum") return null;
  const toks = claim.toks;
  let head = -1, hd = Infinity;
  toks.forEach((t, i) => {
    if (!HEADS.has(t) || t === "max" || t === "min") return;
    const d = Math.abs(i - claim.mentionPos + 0.5);
    if (d < hd && d <= 6) { hd = d; head = i; }
  });
  if (head < 0) return null;
  const t = toks[head - 1];
  if (t && !isStop(t) && !HEADS.has(t) && /^[a-z][a-z]+$/.test(t) && t.length > 2) return [t, toks[head]];
  for (let j = head + 1; j <= Math.min(toks.length - 1, head + 2); j++) {
    const t = toks[j];
    if (t === "for" || t === "of") continue;
  }
  return null;
}

function bindClaims(Q, files) {
  const byToken = new Map();
  const index = () => {
    byToken.clear();
    for (const q of Q.values()) for (const t of q.tokens) { if (!byToken.has(t)) byToken.set(t, []); byToken.get(t).push(q); }
  };
  index();
  const factByKey = new Map();
  for (const q of Q.values()) for (const f of q.facts) factByKey.set(`${f.path}\u0000${f.key}`, f);
  const unbound = [];
  const sentenceBindings = new Map(); // sentence id → Map(qkey → claim)

  const attach = (q, claim, how) => {
    claim.qkey = q.qkey;
    claim.binding = how;
    q.claims.push(claim);
  };

  for (const f of files) for (const claim of f.claims) {
    // 1. explicit keys: tables, frontmatter, inline fields, directives, runtime requirements
    if (claim.explicitKey) {
      const k = claim.explicitKey.startsWith("runtime.") ? claim.explicitKey : qkeyOf(keyTokens(claim.explicitKey).tokens);
      if (!k) continue;
      let q = Q.get(k) || [...Q.values()].find((x) => (x.aliases || []).includes(k));
      if (!q && claim.cls === "answer") { unbound.push(claim); continue; }
      if (!q) {
        const kt = claim.explicitKey.startsWith("runtime.") ? { tokens: [claim.explicitKey.split(".")[1]], role: "min" } : keyTokens(claim.explicitKey);
        q = { qkey: k, tokens: [...kt.tokens].sort(), names: new Set([claim.explicitKey]), facts: [], claims: [], role: kt.role, kinds: new Set([claim.kind]), declared: true };
        Q.set(k, q);
        index();
      }
      // lever 6: a bare figure keyed to `read_timeout_ms` is milliseconds; keyed to `timeout`, any of the usual scales
      if (!claim.unit && claim.kind === "number" && !claim.word && (qKind(q) === "time" || qKind(q) === "data")) {
        const hint = keyTokens(claim.explicitKey).unitHint, u = hint && lookupUnit(hint, { compact: true });
        if (u && u.kind === qKind(q)) Object.assign(claim, { kind: u.kind, lo: claim.lo * u.factor, hi: claim.hi * u.factor, claimLo: claim.claimLo * u.factor, claimHi: claim.claimHi * u.factor, unit: u, unitFromName: true, unitFromContext: true }); // the repair keeps a bare number in the name's unit
        else if (!hint) Object.assign(claim, { kind: qKind(q), scales: qKind(q) === "time" ? [1, 1e-3, 60] : [1] });
      }
      const hidden = claim.cls === "table" && q.tokens.length === 1 && q.facts.length && q.facts.every((f) => f.public === false);
      if (!hidden && (kindsCompatible(claim, qKind(q)) || claim.scales)) { attach(q, claim, "explicit"); continue; }
      if (hidden) { unbound.push(claim); continue; }
    }
    const tokSet = new Set(claim.toks || []);
    for (const t of claim.ticks || []) for (const x of t.tokens) tokSet.add(x);
    let chosen = null, how = null;
    const local = (q) => claim.cls !== "comment" || q.facts.some((f) => f.path === claim.path);
    const visible = (q) => claim.cls === "comment" || q.tokens.length > 1 || !q.facts.length || q.facts.some((f) => f.public !== false);
    const countsOther = (q) => claim.nounAfter && qKind(q) === "number" && LABEL_NOUNS.has(claim.nounAfter) || claim.nounAfter && qKind(q) === "number" && !q.tokens.includes(claim.nounAfter) && !COUNT_NOUNS.has(claim.nounAfter) && (claim.word ? !PREPOSITIONS.has(claim.nounAfter) : !isStop(claim.nounAfter));
    // a sentence that names an option in backticks is about that option, even when we do not know it
    const named = (claim.ticks || []).filter((t) => /[_-]|[a-z][A-Z]|^[A-Z0-9_]{3,}$/.test(t.name) && !/\.\w{1,4}$/.test(t.name) && t.tokens.length);
    const namedElsewhere = named.some((t) => !Q.get(qkeyOf(t.tokens)) && !t.plain);
    const namesOther = (q) => named.some((t) => qkeyOf(t.tokens) !== q.qkey && !(q.aliases || []).includes(qkeyOf(t.tokens)) && (Q.get(qkeyOf(t.tokens)) || !t.plain));
    // 2. a comment right next to a definition (only if the sentence is about it, or is the whole comment)
    if (claim.adjacentKey) {
      const fact = factByKey.get(`${claim.path}\u0000${claim.adjacentKey}`);
      const q = fact && Q.get(fact.qkey);
      const about = q && (q.tokens.every((t) => tokSet.has(t)) || claim.sentenceCount === 1);
      if (q && about && !namesOther(q) && kindsCompatible(claim, qKind(q)) && !(claim.nounAfter && qKind(q) === "number" && !q.tokens.includes(claim.nounAfter) && !COUNT_NOUNS.has(claim.nounAfter) && !isStop(claim.nounAfter))) { chosen = q; how = "adjacent"; }
    }
    // 3. an identifier in backticks names the quantity
    if (!chosen) for (const tick of claim.ticks || []) {
      const k = qkeyOf(tick.tokens);
      const q = Q.get(k);
      if (q && claim.figures > 1 && !claim.subject && distance(claim, q.tokens) > 6 * q.tokens.length) continue; // a figure elsewhere in a sentence full of them
      if (q && local(q) && kindsCompatible(claim, qKind(q)) && !(claim.word && countsOther(q))) { chosen = q; how = "identifier"; break; }
    }
    if (!chosen && claim.subject) { unbound.push(claim); continue; } // "`min_period` (default `100ms`)" is about min_period, known or not
    // 4. every identity token of a quantity appears in the sentence (most specific wins)
    if (!chosen) {
      const cands = new Set();
      for (const t of tokSet) for (const q of byToken.get(t) || []) cands.add(q);
      let best = [], bestLen = 0;
      for (const q of namedElsewhere ? [] : cands) {
        if (!q.tokens.length || !local(q) || !visible(q) || countsOther(q) || namesOther(q)) continue;
        if (q.role && !(claim.toks || []).some((t) => ROLE_CUE.has(t)) && claim.rel === "=" && !claim.roleAdjusted) continue; // "line length 76" is not MIN_LINE_LENGTH
        const optional = OPTIONAL_BY_KIND[claim.kind] || [];
        const required = q.tokens.filter((t) => !optional.includes(t) || tokSet.has(t));
        if (!required.length || !required.every((t) => tokSet.has(t))) continue;
        if (!kindsCompatible(claim, qKind(q)) && !(claim.scales && claim.kind === qKind(q))) continue;
        if (required.length === 1 && q.tokens.length > 1) {
          // a dimension word was left out: demand a limit cue that matches the quantity's role
          const cue = (claim.toks || []).some((t) => ROLE_CUE.has(t)) || claim.rel !== "=";
          if (!(q.role && cue)) continue;
        } else if (q.tokens.length === 1) {
          // a lone token must sit right before the figure: "port 3000", "timeout of 30 s"
          const t = q.tokens[0];
          // a lone word ("port", "interval") names this setting only on a project page, when called the default, or with a matching limit cue
          const vague = claim.cls === "doc" && !PROJECT_PAGE.test(claim.path) && !(claim.mentionsDefault && claim.figures === 1 && !OTHER_DEFAULT.test(claim.sentence)); // "Alloy default timeout" is Alloy's; "The default timeout" is ours
          const p = claim.mentionPos;
          const T = claim.toks || [];
          const adjacent = p !== undefined && (T[p - 1] === t || T[p] === t || (T[p - 2] === t && /^(of|is|to|at|on|be)$/.test(T[p - 1] || "")));
          const cued = p !== undefined && q.role && (claim.rel !== "=" || T.some((x) => ROLE_CUE.has(x))) && T.slice(Math.max(0, p - 4), p).includes(t);
          if (!(adjacent && !vague) && !cued) continue;
        }
        const score = required.length + (q.tokens.length - required.length) * 0.5;
        if (score > bestLen) { best = [q]; bestLen = score; } else if (score === bestLen) best.push(q);
      }
      if (best.length > 1) {
        best.sort((a, b) => distance(claim, a.tokens) - distance(claim, b.tokens));
        if (distance(claim, best[0].tokens) === distance(claim, best[1].tokens)) best = [];
      }
      // the words must stand near the figure, not be scattered over a long sentence
      if (best.length && claim.cls !== "comment" && distance(claim, best[0].tokens.filter((t) => tokSet.has(t) && (claim.toks || []).includes(t))) > 8 * best[0].tokens.length) best = [];
      if (best.length) { chosen = best[0]; how = "tokens"; }
    }
    // 5. prose-only quantity from the noun phrase around the figure
    if (!chosen && claim.cls !== "comment" && claim.cls !== "answer" && englishish(claim.sentence)) {
      const ik = implicitKey(claim);
      if (ik) {
        const k = "~" + qkeyOf(ik);
        let q = Q.get(k);
        if (!q && Q.get(qkeyOf(ik)) && kindsCompatible(claim, qKind(Q.get(qkeyOf(ik))))) q = Q.get(qkeyOf(ik));
        if (!q) {
          q = { qkey: k, tokens: [...ik].sort(), names: new Set([ik.join(" ")]), facts: [], claims: [], role: null, kinds: new Set([claim.kind]), declared: true, implicit: true };
          Q.set(k, q);
        }
        if (kindsCompatible(claim, qKind(q))) { chosen = q; how = "phrase"; }
      }
    }
    if (!chosen) { unbound.push(claim); continue; }
    // one figure per quantity per sentence: keep the closest
    const sid = `${claim.path}:${claim.start}`;
    if (!sentenceBindings.has(sid)) sentenceBindings.set(sid, new Map());
    const sb = sentenceBindings.get(sid);
    const slot = `${chosen.qkey}|${nearBound(claim) || ""}`; // "the min timeout is 5 s and the max timeout is 30 s": two slots
    const prev = sb.get(slot);
    if (prev && how !== "identifier" && prev.binding !== "identifier") {
      if (distance(prev, chosen.tokens) <= distance(claim, chosen.tokens)) { unbound.push(claim); continue; }
      chosen.claims.splice(chosen.claims.indexOf(prev), 1);
      prev.qkey = null;
      unbound.push(prev);
    }
    sb.set(slot, claim);
    attach(chosen, claim, how);
  }
  // role: "max retries" + "up to 5" means the limit equals 5
  for (const q of Q.values()) for (const c of q.claims) {
    if (q.role === "max" && (c.rel === "<=" || c.rel === "<")) Object.assign(c, { rel: "=", lo: c.claimLo, hi: c.claimHi, strictHi: false, roleAdjusted: true });
    if (q.role === "min" && (c.rel === ">=" || c.rel === ">") && c.kind !== "version") Object.assign(c, { rel: "=", lo: c.claimLo, hi: c.claimHi, strictLo: false, roleAdjusted: true });
  }
  return unbound;
}

function bindSide(Q, side) {
  const set = new Set(side.toks);
  for (const t of side.ticks || []) { const q = Q.get(qkeyOf(t.tokens)); if (q) return q; }
  let best = null;
  for (const q of Q.values()) {
    if (!q.tokens.length || q.kinds.has("enum") || q.qkey.startsWith("runtime.")) continue;
    if (q.tokens.length < 2 && !(side.ticks || []).length) continue;
    if (q.tokens.every((t) => set.has(t)) && (!best || q.tokens.length > best.tokens.length)) best = q;
  }
  return best;
}

// ------------------------------------------------------------ deciding

/** Choose one reading per unit-ambiguous fact: the one that explains the most claim weight. */
function chooseScales(q) {
  for (const f of q.facts) {
    if (!f.scales || f.scales.length < 2) continue;
    let best = f.scales[0], bestW = -1;
    for (const s of f.scales) {
      const probe = { ...f, scaleChosen: s };
      const w = q.claims.reduce((acc, c) => acc + (supports(probe, c) ? c.weight : 0), 0);
      if (w > bestW + 1e-9) { bestW = w; best = s; }
    }
    f.scaleChosen = best;
    f.scaleExplained = bestW > 0 && best !== f.scales[0];
  }
}

const PORT_DIR = { golang: "go", go: "go", python: "py", elixir: "ex", rust: "rs", php: "php", java: "java", ruby: "rb", dotnet: "cs", node: "js", nodejs: "js", javascript: "js", typescript: "js" };
/** The language port a path belongs to ("python/…", "docs/golang/…"), or null. */
function portOf(path) { for (const d of path.split("/").slice(0, -1)) if (PORT_DIR[d.toLowerCase()]) return PORT_DIR[d.toLowerCase()]; return null; }

/** "cmd/loki-canary/main.go": the settings of one tool among several, which only its own docs describe. */
function toolOf(path) { const m = /(?:^|\/)(?:cmd|tools|utils|scripts)\/([\w-]+)\/./.exec(path); return m ? m[1].toLowerCase() : null; }
const dirOf = (path) => path.slice(0, path.lastIndexOf("/") + 1);

/** "min" or "max" written just before the figure, if any. */
function nearBound(claim) {
  if (claim.rel === ">=" || claim.rel === ">") return "min";
  if (claim.rel === "<=" || claim.rel === "<") return "max";
  const T = claim.toks || [], at = claim.mentionPos ?? T.length;
  for (let i = at - 1; i >= Math.max(0, at - 5); i--) if (T[i] === "min" || T[i] === "max") return T[i];
  return null;
}

/** The language of a code file: its port folder, else its extension. */
function langOf(path) { if (!path.split("/").pop().includes(".")) return portOf(path); return portOf(path) || { js: "js", py: "py", go: "go", rs: "rs", java: "java", rb: "rb", php: "php", cs: "cs", ex: "ex", exs: "ex" }[CODE_EXT[path.split(".").pop().toLowerCase()] || path.split(".").pop().toLowerCase()] || null; }

/** The bound a claim speaks about: from its own key when it has one, else from its words. */
function claimRole(claim, q) {
  if (claim.roleAdjusted) return { role: q.role, keyed: false }; // "up to 5" already read as the limit itself
  if (claim.explicitKey && !claim.explicitKey.startsWith("runtime.")) return { role: keyTokens(claim.explicitKey).role, keyed: true };
  if (claim.subject) return { role: claim.subject.role || null, keyed: true };
  if (claim.rel === ">=") return { role: "min", keyed: false };
  if (claim.rel === "<=") return { role: "max", keyed: false };
  const T = claim.toks || [], at = claim.mentionPos ?? T.length;
  for (let i = at - 1; i >= Math.max(0, at - 5); i--) if (T[i] === "min" || T[i] === "max") return { role: T[i], keyed: false }; // "the min timeout is 5s and the max timeout is 30s"
  return { role: null, keyed: false };
}

/** A page named after a component describes that component. */
function ownPage(claim, f) {
  const page = claim.path.split("/").pop().replace(/\.\w+$/, "").toLowerCase();
  if (page.length <= 2) return false;
  const parts = f.path.toLowerCase().replace(/\.[^/.]+$/, "").split("/");
  const base = parts.pop().split(".");
  // the component's folder, or its own file and its types, config or defaults; toast.animation.ts is the toast's animation
  return parts.includes(page) && !(base[0] === page && base.length > 1 && !/^(types?|config|constants?|defaults?|options|props|index)$/.test(base[1]))
    || base[0] === page && (base.length === 1 || /^(types?|config|constants?|defaults?|options|props|index)$/.test(base[1]));
}

function relevantAnchors(q, claim) {
  let anchors = q.facts.filter((f) => ANCHOR_CLASSES.has(f.cls) && f.versionRole !== "used");
  // a percentage is comparable only with a percentage or a fraction, never with basis points or a count
  if (claim && claim.unit && claim.unit.alias === "%") anchors = anchors.filter((f) => (f.unit && f.unit.alias === "%") || (!f.unit && f.kind === "number" && Number.isFinite(f.lo) && f.lo >= 0 && (f.hi <= 1 || (!Number.isInteger(f.lo) && f.hi < 10)))); // 1.5 = 150%; 12.5 basis points and 2.5 s are not
  if (claim && claim.kind !== "version" && claim.cls !== "comment") {
    anchors = anchors.filter((f) => !f.instance && (f.cls !== "code" || (portOf(claim.path) ? langOf(f.path) === portOf(claim.path) : portOf(f.path) === null)));
    const text = `${claim.path} ${claim.sentence}`.toLowerCase();
    anchors = anchors.filter((f) => { const tool = toolOf(f.path); return !tool || text.includes(tool); });
    // an unexported constant deep in the tree is an internal of its package, not a documented setting
    anchors = anchors.filter((f) => f.public !== false || dirOf(f.path).split("/").length <= 3 || claim.path.startsWith(dirOf(f.path)));
    // words alone reach settings near the surface; deep in a large tree the sentence must also name the component
    if (claim.binding === "tokens") anchors = anchors.filter((f) => { const d = dirOf(f.path).split("/").filter(Boolean); return f.cls !== "code" || d.length < 3 || d.slice(-2).some((x) => text.includes(x.toLowerCase())); });
    // docs/middleware/session.md describes middleware/session/, not its neighbours
    const own = anchors.filter((f) => ownPage(claim, f));
    if (own.length) anchors = own;
    // retention_period and MIN_RETENTION_PERIOD share their words but not their meaning
    const { role, keyed } = claimRole(claim, q);
    anchors = anchors.filter((f) => (f.role || null) === role || (!keyed && !f.role && !anchors.some((g) => g.role === role)));
  }
  if (claim && anchors.some((f) => f.scope !== undefined)) {
    // nested manifests (monorepo packages) speak only for their own subtree
    const inScope = anchors.filter((f) => f.scope && claim.path.startsWith(f.scope));
    const deepest = inScope.reduce((m, f) => Math.max(m, f.scope.length), 0);
    anchors = deepest ? inScope.filter((f) => f.scope.length === deepest) : anchors.filter((f) => !f.scope);
  }
  if (claim && claim.mentionsDefault) {
    const d = anchors.filter((f) => f.isDefault);
    if (d.length) return d;
    return anchors.filter((f) => f.cls !== "config"); // a config file shows one setup; it cannot refute a default
  }
  return anchors;
}

function fixFor(claim, target) {
  if (!target || claim.rel === "range") return null;
  if (claim.kind === "enum") return { path: claim.path, start: claim.numStart, end: claim.numEnd, newText: target.value };
  if (claim.kind === "version") {
    const t = formatVersion(target.lo);
    return t === claim.raw ? null : { path: claim.path, start: claim.numStart, end: claim.numEnd, newText: t };
  }
  const r = readings(target)[0];
  if (!r || !Number.isFinite(r.lo)) return null;
  const v = target.unit && target.unit.alt ? r.lo : (r.lo + r.hi) / 2;
  const raw = String(claim.raw);
  if (claim.unitFromContext || !claim.unit) {
    const f = claim.unit ? claim.unit.factor : 1;
    const n = v / f;
    if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return null;
    const numText = /^[\d.,_eE+-]+/.exec(raw);
    if (!numText) return null;
    return { path: claim.path, start: claim.numStart, end: claim.numStart + numText[0].length, newText: tidy(n) };
  }
  if (claim.word) return null;
  const glued = /^[\d.,_]+[A-Za-zµμ%]/.test(raw);
  let text = formatQuantity(v, claim.kind, claim.unit);
  if (glued) text = text.replace(/^([\d.]+) /, "$1");
  if (text === raw) return null;
  return { path: claim.path, start: claim.numStart, end: claim.numEnd, newText: text };
}

const SURFACE = /(^|\/)(cli|main|server|serve|app|index|config|settings|constants?|defaults?|options?|__init__|__main__)\.\w+$/i;
/** Words that may stand between a name and its figure: "timeout is set to 30 s", "limited to at most 5". */
const LINK = new Set(["is", "are", "was", "be", "of", "to", "at", "by", "on", "in", "default", "set", "currently", "up", "most", "least", "only", "exactly", "the", "a", "an", "for", "after", "within", "every", "max", "min", "limited", "limit", "value", "out", "than", "no", "more", "less", "will", "time", "interval", "cap", "capped", "than", "per", "size", "ttl"]);

/** The directory a page speaks for: its own package or tool folder, or the whole project ("" for root and docs/). */
function homeOf(path) {
  const d = path.split("/").slice(0, -1);
  const docs = d.findIndex((x) => /^(docs?|documentation|website|site|guides?|wiki|content|notes?)$/i.test(x));
  const own = docs >= 0 ? d.slice(0, docs) : d;
  return own.length ? own.join("/") + "/" : "";
}

/** Do the name's words lead straight into the figure (or follow right behind it: "a 30 second timeout")? */
function statesFigure(q, c) {
  const T = c.toks || [], at = c.mentionPos ?? 0;
  let near = -1;
  for (let i = at - 1; i >= 0 && near < 0; i--) { if (q.tokens.includes(T[i])) near = i; else if (!LINK.has(T[i])) break; }
  if (near < 0) for (let i = at; i <= at + 2 && i < T.length && near < 0; i++) if (q.tokens.includes(T[i])) near = i;
  if (near < 0) return false;
  return q.tokens.every((t) => T.some((x, i) => x === t && Math.abs(i - near) <= 4) || (OPTIONAL_BY_KIND[c.kind] || []).includes(t));
}
const wordsIn = (s) => (s.match(/\S+/g) || []).length;
const lastSeg = (k) => coreName(String(k).split(".").pop()).join("_");

/** Every anchor in the project filed under the last part of its name. */
function indexNames(Q) {
  const by = new Map();
  for (const q of Q.values()) for (const f of q.facts) if (ANCHOR_CLASSES.has(f.cls) && f.kind !== "version") {
    const k = lastSeg(f.key);
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(f);
  }
  return by;
}

/**
 * Is the evidence strong enough to say a sentence is wrong? Two things must hold: the sentence states
 * the value of this very setting (by name, plainly, with one figure), and the setting has one value in
 * the project. Anything weaker is reported as information.
 */
function strongEvidence(q, c, anchorsAll, names) {
  if (c.cls === "answer") return true;
  if (c.binding === "phrase") return false; // a noun phrase met by chance is the weakest binding there is
  if (c.kind === "version") {
    // a nested README speaks for the manifest beside it, not for one further up
    const dir = dirOf(c.path);
    if (dir && homeOf(c.path) === dir && !anchorsAll.some((a) => (a.scope || "") === dir)) return false;
    return !!c.requirement;
  }
  if (/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(c.sentence)) return false; // word order rules below are for English
  const home = homeOf(c.path);
  const anchors = anchorsAll.filter((a) => a.path.startsWith(home));
  if (c.kind === "enum" && /\//.test(c.value) && !anchors.some((a) => /\//.test(String(a.value)))) return false; // a path beside a bare name
  const key = c.explicitKey || (c.subject && c.subject.name);
  const named = key ? anchors.filter((a) => sameName(a.key, key)) : anchors;
  if (!named.length) return false;
  // a dotted path given in full is unique, whatever its last word is
  if (key && key.includes(".") && named.some((a) => a.key.includes(".") && coreName(a.key).join(".") === coreName(key).join("."))) return true;
  // the same name elsewhere in the project with the stated value, or with several: which one is meant?
  const twins = (names.get(lastSeg(named[0].key)) || []).filter((f) => !anchors.includes(f) && f.kind === named[0].kind && (f.role || null) === (named[0].role || null) && !f.instance && f.versionRole !== "used");
  const paged = named.every((a) => ownPage(c, a));
  if (!paged && twins.some((f) => supports(f, c))) return false;
  if (!paged && coreName(named[0].key.split(".").pop()).length < 2 && twins.some((f) => !sameValue(f, named[0]))) return false;
  if (named.some((a) => supports(a, c))) return false;
  if (c.documentedDefault) { // a docstring describes its own function; a type's @default, its own module
    // a type's @default is defined in its own file, or in a defaults or config module beside it
    const near = named.filter((a) => a.path === c.path || (c.documentedDefault === "type" && dirOf(a.path) === dirOf(c.path) && (a.declaredDefault || /default|config|option|setting|constant/i.test(a.path.split("/").pop()))));
    if (!near.length || near.some((a) => supports(a, c))) return false;
  }
  // one key with several values in the same table or page is per-context ("top_k: 5 for chunks, 15 for relationships")
  if (key && (q.claims || []).some((o) => o !== c && o.path === c.path && o.explicitKey && sameName(o.explicitKey, key) && keyTokens(o.explicitKey).role === keyTokens(key).role && !supportsClaim(o, c))) return false;
  if (key) { // a one-word key ("image", "timeout") needs its component's own page
    if (coreName(key).length + (keyTokens(key).role ? 1 : 0) > 1 || paged || (home && !/(^|\/)docs?\//.test(c.path))) return true;
    // or the sentence calls it the default and the project defines that exact name once
    const exact = named.filter((a) => a.key === key || a.key.split(".").pop() === key);
    if (/\bdefaults?\b/i.test(c.sentence) && exact.length === 1 && !twins.length && /^\W*(?:the\s+)?default\b|\bdefaults?\s+(?:to|is)\b/i.test(c.sentence)) return true;
    return !c.path.includes("/") && named.every((a) => dirOf(a.path).split("/").length <= 2);
  }
  if (c.cls === "comment") {
    // beside its constant, a comment restates the value as a bare figure ("// 100MiB") or by name ("retry up to 5 times")
    if (c.binding !== "adjacent") return true; // already information
    const n = wordsIn(c.sentence);
    if (/;/.test(c.sentence)) return false; // two clauses: an explanation
    return (n <= 3 && !!c.unit && c.unit.alias !== "%") || (n <= 10 && coreName(named[0].key).every((w) => (c.toks || []).includes(w)) && statesFigure(q, c));
  }
  if (c.figures > 1 || wordsIn(c.sentence) > 25) return false;
  if (/^\W*`[\w./-]+\.(?:go|js|ts|py|rs|mjs|rb|java|c|h)`/.test(c.sentence)) return false; // about a file, not the setting
  const T = c.toks || [];
  if (!statesFigure(q, c)) return false;
  if (q.tokens.length === 1 && !c.roleAdjusted && !c.mentionsDefault && !/\b(?:listens?|runs?|starts?|serves?|served|binds?|lasts?|expires?|is|are)\b/i.test(c.sentence)) return false;
  if (/\b(?:already|another|something|other)\b/i.test(c.sentence)) return false;
  const t0 = q.tokens[0];
  const defaultNext = q.tokens.length === 1 && new RegExp(String.raw`\bdefault\s+(?:\w+\s+)?${t0}|\b${t0}\w*\s+(?:\w+\s+)?(?:defaults?|\(default)`, "i").test(c.sentence.replace(/[`*_]/g, ""));
  if (q.tokens.length === 1) return c.roleAdjusted || (PROJECT_PAGE.test(c.path) || defaultNext) && named.some((a) => dirOf(a.path).split("/").length <= 2 || SURFACE.test(a.path) || a.cls !== "code");
  // every word of the setting's own name must be there: "client request send limit" is not max_send_bytes of the proxy
  const tickWords = (c.ticks || []).flatMap((t) => t.tokens);
  return named.some((a) => coreName(a.key.split(".").pop()).every((w) => T.includes(w) || tickWords.includes(w) || (OPTIONAL_BY_KIND[c.kind] || []).includes(w)));
}

function decide(q, diags, names = new Map(), vault = true) {
  chooseScales(q);
  const kind = qKind(q);
  q.kind = kind;
  const anchorsAll = relevantAnchors(q);
  q.status = "ok";
  for (const c of q.claims) c.status = "ok";
  if (!q.claims.length) return;
  if (anchorsAll.length) {
    for (const c of q.claims) {
      const anchors = relevantAnchors(q, c);
      if (!anchors.length) { c.unchecked = true; continue; }
      // "values over 1 enable…" describes a condition, not the value; only limits are checked as bounds
      if (c.rel !== "=" && c.rel !== "range" && !c.roleAdjusted && c.kind !== "version") { c.unchecked = true; continue; }
      const support = anchors.filter((a) => supports(a, c));
      c.support = support.map((a) => a.id);
      if (support.length) continue;
      // evidence: who else agrees with this claim?
      // a sentence copied into several files is one witness, however often it is repeated
      const seen = new Set([c.masked]);
      const allies = c.cls === "answer" ? [] : q.claims.filter((o) => o !== c && o.path !== c.path && o.cls !== "answer" && supportsClaim(o, c) && !seen.has(o.masked) && seen.add(o.masked));
      const allyWeight = allies.reduce((a, o) => a + o.weight, c.weight);
      const anchorWeight = Math.max(...anchors.map((a) => a.weight));
      const contested = allyWeight > anchorWeight;
      const distinct = [];
      for (const a of anchors) if (!distinct.some((d) => sameValue(d, a))) distinct.push(a);
      const values = distinct.map((a) => show(a));
      const target = distinct.length === 1 ? anchors.slice().sort((a, b) => b.weight - a.weight)[0] : null;
      c.status = contested ? "contested" : "contradicted";
      c.against = anchors.map((a) => a.id);
      q.status = "cracked";
      const lead = anchors.slice().sort((a, b) => b.weight - a.weight)[0];
      const msg = contested
        ? `${cap(CLASS_LABEL[c.cls])} say ${show(c)} here and in ${allies.length} other place${allies.length === 1 ? "" : "s"}, but ${q.names.size ? [...q.names][0] : "the code"} is ${show(lead)} (${where(lead)}). Which one is wrong?`
        : `Says ${show(c)}, but ${distinct.length === 1 ? lead.key : [...q.names][0]} is ${values.join(" / ")} (${anchors.map(where).slice(0, 3).join(", ")}).`;
      diags.push({
        path: c.path, line: c.line, start: c.numStart, end: c.numEnd,
        // code that holds several values under one name cannot say which of them the sentence means
        severity: c.cls === "answer" ? "error" : (distinct.length > 1 && c.kind !== "version") || !strongEvidence(q, c, anchors, names) ? "info" : c.cls === "comment" && c.binding !== "adjacent" && !c.documentedDefault ? "info" : contested ? "warning" : c.cls === "comment" || c.cls === "note" ? "warning" : "error",
        code: contested ? "contested" : "contradicted", message: msg, ...(contested && c.cls !== "answer" && !c.explicitKey && !c.subject ? { severity: "info" } : {}), claimId: c.id, qkey: q.qkey,
        fix: contested ? null : fixFor(c, target),
        related: anchors.slice(0, 5).map((a) => ({ path: a.path, line: a.line, start: a.start, end: a.end, message: `${a.key} = ${show(a)} (${CLASS_LABEL[a.cls]})` })),
      });
    }
    return;
  }
  // no anchors: the claims judge each other (but feature-specific runtime requirements may differ legitimately).
  // An AI answer is never a judge here: it is checked against what the project's own prose settled.
  if (q.qkey.startsWith("runtime.")) return;
  const docs = q.claims.filter((c) => c.cls !== "answer" && !c.pageMeta && !c.documentedDefault); // a docstring's default belongs to its own function
  const answers = q.claims.filter((c) => c.cls === "answer");
  let settled = null; // {test(c), show, keepers}
  if (kind === "enum" || docs.every((c) => c.kind === "enum")) {
    if (docs.length >= 2) {
      const r = enumCulprits(docs.map((c) => ({ value: c.value, weight: c.weight })));
      for (const i of r.drop) report(docs[i], r, `\`${r.value}\``);
      if (!r.contested) settled = { keepers: [...r.keep].map((k) => docs[k]) };
    } else if (docs.length === 1) settled = { keepers: docs };
  } else if (docs.length >= 2) {
    const r = culprits(docs.map((c) => ({ ...intervalOf(c), weight: c.weight + (c.recency || 0) })));
    for (const i of r.drop) {
      if (docs[i].rel === ">") continue; // "`merge_threads` > 1 stacks…" describes a condition; it can judge, it is not reported
      const keepers = [...r.keep].map((k) => docs[k]).sort((a, b) => (a.rel === ">") - (b.rel === ">"));
      report(docs[i], r, show(keepers[0]), keepers);
    }
    if (!r.contested) settled = { keepers: [...r.keep].map((k) => docs[k]) };
  } else if (docs.length === 1) settled = { keepers: docs };
  if (settled && answers.length) {
    for (const c of answers) {
      if (settled.keepers.some((k) => supportsClaim(k, c))) { c.support = settled.keepers.map((k) => k.id); continue; }
      c.status = "contradicted";
      q.status = "cracked";
      const lead = settled.keepers[0];
      diags.push({
        path: c.path, line: c.line, start: c.numStart, end: c.numEnd, severity: "error", code: "contradicted", qkey: q.qkey, claimId: c.id,
        message: `Says ${show(c)}, but the project's own docs say ${show(lead)} (${settled.keepers.slice(0, 3).map(where).join(", ")}).`,
        fix: fixFor(c, lead), grade: "consensus",
        related: settled.keepers.slice(0, 5).map((o) => ({ path: o.path, line: o.line, start: o.numStart, end: o.numEnd, message: `${show(o)} (${CLASS_LABEL[o.cls]})` })),
      });
    }
  }

  function report(c, r, winner, keepers = []) {
    c.status = r.contested ? "contested" : "disputed";
    c.confidence = r.confidence;
    q.status = "cracked";
    const others = keepers.length ? keepers : q.claims.filter((o) => o.status === "ok");
    diags.push({
      path: c.path, line: c.line, start: c.numStart, end: c.numEnd, // in a code base, two pages sharing a noun phrase, or two option tables sharing a key, are weak evidence
      // in a code base, pages that disagree with each other and not with code stay information, even when both name the option:
      // measured on 547 repositories, that rule raised 208 loud disputes, almost all per-function docstrings and generated clients
      severity: r.contested || (!vault && !/(^|\/)(notes?|journal|vault|wiki|daily)\//i.test(c.path)) || (c.cls === "doc" && !c.explicitKey && !c.subject && (c.figures > 1 || wordsIn(c.sentence) > 25)) || (q.implicit && c.cls === "doc") || (c.cls === "table" && others.every((o) => o.cls === "table")) ? "info" : "warning",
      code: r.contested ? "contested" : "disputed", qkey: q.qkey, claimId: c.id,
      message: r.contested
        ? `Disagrees about ${[...q.names][0]}: ${show(c)} here, ${winner} elsewhere. No source outweighs the other.`
        : `Says ${show(c)}, but ${others.length} other source${others.length === 1 ? "" : "s"} say ${winner} (${others.slice(0, 3).map(where).join(", ")}).`,
      fix: r.contested ? null : fixFor(c, others[0]),
      related: others.slice(0, 5).map((o) => ({ path: o.path, line: o.line, start: o.numStart, end: o.numEnd, message: `${show(o)} (${CLASS_LABEL[o.cls]})` })),
    });
  }
}

/**
 * Exact posterior probability that claim c is wrong, from every source that speaks about q:
 * the anchors relevant to it, the project's own prose, and c itself (an AI answer only counts
 * as evidence about itself). Weights are log-odds of measured competence (reliability.mjs).
 */
function pWrongOf(q, c) {
  const sources = [...relevantAnchors(q, c), ...q.claims.filter((o) => o === c || (o.cls !== "answer" && !o.unchecked))];
  const idx = sources.indexOf(c);
  if (c.kind === "enum" || sources.some((s) => s.kind === "enum")) {
    const tally = new Map();
    for (const s of sources) { const v = String(s.value).toLowerCase(); tally.set(v, (tally.get(v) || 0) + s.weight); }
    const top = Math.max(0, ...tally.values());
    let z = Math.exp(-top);
    for (const w of tally.values()) z += Math.exp(w - top);
    return 1 - Math.exp(tally.get(String(c.value).toLowerCase()) - top) / z;
  }
  const items = sources.map((s) => ({ ...intervalOf(s), weight: s.weight }));
  if (items.some((it) => it.lo === undefined)) return null;
  return posterior(items).pWrong[idx];
}

function sameValue(a, b) {
  if (a.kind === "enum" || b.kind === "enum") return a.kind === b.kind && String(a.value).toLowerCase() === String(b.value).toLowerCase();
  const x = intervalOf(a), y = intervalOf(b);
  return x && y && overlaps(x, y) && overlaps(y, x);
}

function supportsClaim(a, b) {
  if (a.kind === "enum" || b.kind === "enum") return a.kind === b.kind && String(a.value).toLowerCase() === String(b.value).toLowerCase();
  const x = intervalOf(a), y = intervalOf(b);
  return x && y && overlaps(x, y);
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Versions things run on must not be below the minimum the project declares. */
function checkVersions(q, diags) {
  if (!q.qkey.startsWith("runtime.")) return;
  const rt = q.qkey.split(".")[1];
  const minSources = q.facts.filter((f) => f.versionRole === "min" && !f.scope);
  if (!minSources.length) return;
  const minLo = Math.max(...minSources.map((m) => m.lo));
  const lead = minSources.find((m) => m.lo === minLo);
  for (const u of q.facts.filter((f) => f.versionRole === "used")) {
    if (u.hi < minLo) {
      q.status = "cracked";
      diags.push({
        path: u.path, line: u.line, start: u.start, end: u.end, severity: "warning", code: "version-below-minimum", qkey: q.qkey,
        message: `Uses ${rt} ${show(u)}, but the declared minimum is ${formatVersion(minLo)} (${where(lead)}).`,
        related: [{ path: lead.path, line: lead.line, start: lead.start ?? lead.numStart, end: lead.end ?? lead.numEnd, message: `minimum ${formatVersion(minLo)}` }],
      });
    }
  }
}

/** The best current value of a quantity, as an interval, or null if unsettled. */
function settledValue(q) {
  const anchors = relevantAnchors(q);
  if (anchors.length) {
    let lo = -Infinity, hi = Infinity;
    for (const a of anchors) { const r = intervalOf(a); if (!r) return null; lo = Math.max(lo, r.lo); hi = Math.min(hi, r.hi); }
    return lo <= hi ? { lo, hi, from: anchors } : null;
  }
  const ok = q.claims.filter((c) => c.status === "ok" && c.kind !== "enum");
  if (!ok.length) return null;
  let lo = -Infinity, hi = Infinity;
  for (const c of ok) { const r = intervalOf(c); lo = Math.max(lo, r.lo); hi = Math.min(hi, r.hi); }
  return lo <= hi ? { lo, hi, from: ok } : null;
}

/** A documented arithmetic rule: bind every name, type-check dimensions, then decide by interval arithmetic. */
function checkArithmetic(Q, rel, diags, checked) {
  const env = { ...rel.consts }, bound = {};
  for (const name of new Set([...variables(rel.lhs.ast), ...variables(rel.rhs.ast)])) {
    if (env[name]) continue;
    const q = Q.get(qkeyOf(keyTokens(name).tokens));
    if (!q) return;
    const kind = qKind(q);
    if (!kind || kind === "enum" || kind === "version") return;
    const v = settledValue(q);
    if (!v) return;
    env[name] = { lo: v.lo, hi: v.hi, kind };
    bound[name] = { q, from: v.from[0] };
  }
  let dl, dr;
  try { dl = dimension(rel.lhs.ast, env); dr = dimension(rel.rhs.ast, env); } catch (e) {
    rel.status = "ill-typed";
    diags.push({ path: rel.path, line: rel.line, start: rel.start, end: rel.end, severity: "info", code: "rule-ill-typed", message: `Documented rule cannot hold in any units: ${rel.lhs.src} ${e.message}.` });
    return;
  }
  if (JSON.stringify(Object.entries(dl).sort()) !== JSON.stringify(Object.entries(dr).sort())) {
    rel.status = "ill-typed";
    diags.push({ path: rel.path, line: rel.line, start: rel.start, end: rel.end, severity: "info", code: "rule-ill-typed", message: `Documented rule compares ${dimText(dl)} (${rel.lhs.src}) with ${dimText(dr)} (${rel.rhs.src}).` });
    return;
  }
  const r = decideRule(rel.lhs.ast, rel.op, rel.rhs.ast, env);
  rel.status = r.verdict;
  rel.bound = Object.fromEntries(Object.entries(bound).map(([k, b]) => [k, b.q.qkey]));
  checked.push(rel);
  if (r.verdict !== "broken" && r.verdict !== "at-risk") return;
  const kind = Object.values(env).find((e) => e.kind && e.kind !== "number")?.kind || "number";
  const fmt = (iv) => (iv.lo === iv.hi ? formatQuantity(iv.lo, kind) : `${formatQuantity(iv.lo, kind)}–${formatQuantity(iv.hi, kind)}`);
  const opText = { "<": "less than", "<=": "at most", ">": "greater than", ">=": "at least" }[rel.op];
  const vals = Object.entries(bound).map(([k, b]) => `${k} = ${show(b.from)}`).join(", ");
  diags.push({
    path: rel.path, line: rel.line, start: rel.start, end: rel.end, severity: r.verdict === "broken" ? "warning" : "info",
    code: r.verdict === "broken" ? "rule-broken" : "rule-at-risk",
    message: r.verdict === "broken"
      ? `${rel.path === ".kintsugi/rules.md" ? "Rule" : "Documented rule"} broken: ${rel.lhs.src} is ${fmt(r.lhs)}, which is not ${opText} ${rel.rhs.ast.op === "var" && rel.rhs.ast.name.startsWith("$") ? fmt(r.rhs) : `${rel.rhs.src} (${fmt(r.rhs)})`}. Values: ${vals}.`
      : `Documented rule can break: ${rel.lhs.src} ranges over ${fmt(r.lhs)} and ${rel.rhs.src} over ${fmt(r.rhs)}; some allowed values break it. Values: ${vals}.`,
    related: Object.entries(bound).map(([k, b]) => ({ path: b.from.path, line: b.from.line, start: b.from.start ?? b.from.numStart, end: b.from.end ?? b.from.numEnd, message: `${k} = ${show(b.from)}` })),
    exact: r.exact,
  });
}

function checkRelations(Q, relations, diags) {
  const checked = [];
  for (const rel of relations) {
    if (rel.arith) { checkArithmetic(Q, rel, diags, checked); continue; }
    const a = bindSide(Q, rel.left), b = bindSide(Q, rel.right);
    if (!a || !b || a === b) continue;
    const ka = qKind(a), kb = qKind(b);
    if (!ka || ka !== kb || ka === "enum") continue;
    const va = settledValue(a), vb = settledValue(b);
    if (!va || !vb) continue;
    rel.left.qkey = a.qkey; rel.right.qkey = b.qkey;
    checked.push(rel);
    // nodes: Z (zero), A, B. Bounds: A − Z ≤ hi, Z − A ≤ −lo. Relation A < B: A − B < 0 → edge B→A (c 0, strict)
    const edges = [];
    const bound = (n, v, src) => {
      if (Number.isFinite(v.hi)) edges.push({ from: "Z", to: n, c: v.hi, src });
      if (Number.isFinite(v.lo)) edges.push({ from: n, to: "Z", c: -v.lo, src });
    };
    bound("A", va, a); bound("B", vb, b);
    const strict = rel.op === "<" || rel.op === ">";
    if (rel.op === "<" || rel.op === "<=") edges.push({ from: "B", to: "A", c: 0, strict, src: rel });
    else edges.push({ from: "A", to: "B", c: 0, strict, src: rel });
    const cycle = negativeCycle(["Z", "A", "B"], edges);
    if (!cycle) continue;
    rel.status = "violated";
    const fa = va.from[0], fb = vb.from[0];
    const opText = { "<": "less than", "<=": "at most", ">": "greater than", ">=": "at least" }[rel.op];
    diags.push({
      path: rel.path, line: rel.line, start: rel.start, end: rel.end, code: "invariant-violated",
      severity: [[rel.left, a], [rel.right, b]].every(([side, q]) => (side.ticks || []).some((t) => [...q.names].some((n) => sameName(n, t.name)))) ? "warning" : "info", // rules named by words alone bind loosely
      message: `Documented rule broken: ${[...a.names][0]} (${show(fa)}) should be ${opText} ${[...b.names][0]} (${show(fb)}).`,
      related: [fa, fb].map((x) => ({ path: x.path, line: x.line, start: x.start ?? x.numStart, end: x.end ?? x.numEnd, message: `${x.key || [...(x.qkey === a.qkey ? a.names : b.names)][0]} = ${show(x)}` })),
      core: cycle.map((e) => (e.src && e.src.id ? e.src.id : e.src && e.src.qkey)),
    });
  }
  return checked;
}

// ------------------------------------------------------------ public API

/**
 * Analyse extracted files (from extractFile). Options: {recency: Map(path → 0..1)}.
 * Returns {quantities, diagnostics, coverage, gaps, relations, claims, facts, unbound}.
 */
export function analyze(files, options = {}) {
  const fresh = files.map((f) => ({
    ...f,
    facts: f.facts.map((x) => ({ ...x })),
    claims: f.claims.map((x) => ({ ...x, recency: options.recency ? (options.recency.get(x.path) || 0) * 0.25 : 0 })),
    relations: (f.relations || []).map((x) => ({ ...x, left: { ...x.left }, right: { ...x.right } })),
  }));
  const Q = buildQuantities(fresh);
  const unbound = bindClaims(Q, fresh);
  const diags = [];
  const names = indexNames(Q);
  const vault = !fresh.some((f) => f.type === "code"); // notes judge each other; in a code base the code does
  for (const q of Q.values()) {
    const from = diags.length;
    decide(q, diags, names, vault);
    for (let k = from; k < diags.length; k++) {
      const d = diags[k];
      const c = d.claimId && q.claims.find((x) => x.id === d.claimId);
      if (c) { const pw = pWrongOf(q, c); if (pw !== null) { d.pWrong = pw; c.pWrong = pw; } }
    }
    checkVersions(q, diags);
  }
  const relations = checkRelations(Q, fresh.flatMap((f) => f.relations), diags);
  const claims = fresh.flatMap((f) => f.claims);
  const facts = fresh.flatMap((f) => f.facts);
  // coverage
  let sentences = 0, quantitative = 0;
  for (const f of fresh) { sentences += f.stats.sentences; quantitative += f.stats.quantitative; }
  const proseClaims = claims.filter((c) => c.cls !== "frontmatter" && c.cls !== "field" && c.cls !== "answer");
  const bound = proseClaims.filter((c) => c.qkey);
  const checked = bound.filter((c) => { const q = Q.get(c.qkey); return q && (relevantAnchors(q, c).length || q.claims.length > 1); });
  const flagged = claims.filter((c) => c.status && c.status !== "ok");
  const coverage = {
    files: fresh.filter((f) => f.type !== "skip").length,
    sentences, quantitative,
    claims: proseClaims.length, bound: bound.length, checked: checked.length, flagged: flagged.length,
    facts: facts.length,
    checkable: quantitative ? Math.min(1, checked.length / quantitative) : 0,
  };
  // negative space: facts that no prose mentions, in a project that has docs
  const hasDocs = fresh.some((f) => (f.type === "markdown" || f.type === "rst" || f.type === "tex"));
  const gaps = [];
  if (hasDocs) for (const q of Q.values()) {
    if (!q.facts.length || q.claims.length || q.qkey.startsWith("runtime.")) continue;
    const f = q.facts.find((x) => x.cls === "code") || q.facts[0];
    if (q.tokens.length < 2 && !q.role) continue;
    gaps.push({ qkey: q.qkey, name: f.key, value: show(f), path: f.path, line: f.line, definitions: q.facts.length });
  }
  diags.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.start - b.start));
  const quantities = [...Q.values()].map((q) => ({
    qkey: q.qkey, names: [...q.names], kind: q.kind || qKind(q), status: q.status || "ok", role: q.role, declared: !!q.declared,
    facts: q.facts.map((f) => f.id), claims: q.claims.map((c) => c.id), value: q.facts.length ? show(q.facts[0]) : q.claims.length ? show(q.claims[0]) : null,
  }));
  return { quantities, diagnostics: diags, coverage, gaps, relations, claims, facts, unbound, _Q: Q };
}

/** Everything known about the claim or fact at a position. */
export function explain(result, path, offset) {
  const c = result.claims.find((x) => x.path === path && offset >= x.start && offset <= x.end && (x.numStart === undefined || (offset >= x.numStart - 40 && offset <= x.numEnd + 40)))
    || result.claims.find((x) => x.path === path && offset >= x.start && offset <= x.end);
  const f = !c && result.facts.find((x) => x.path === path && offset >= x.start - 60 && offset <= x.end + 2);
  const target = c || f;
  if (!target) return null;
  const q = target.qkey && result._Q.get(target.qkey);
  const facts = q ? q.facts : [];
  const claims = q ? q.claims : [];
  const diag = result.diagnostics.find((d) => d.claimId === target.id) || null;
  return {
    kind: c ? "claim" : "fact",
    target: c ? { path: c.path, line: c.line, sentence: c.sentence, says: show(c), status: c.status || "unbound", binding: c.binding || null } : { path: f.path, line: f.line, key: f.key, value: show(f), cls: f.cls, scale: f.scaleChosen, scaleExplained: !!f.scaleExplained },
    quantity: q ? { qkey: q.qkey, names: [...q.names], kind: q.kind, role: q.role } : null,
    facts: facts.map((x) => ({ path: x.path, line: x.line, key: x.key, value: show(x), cls: x.cls, versionRole: x.versionRole })),
    claims: claims.map((x) => ({ path: x.path, line: x.line, says: show(x), status: x.status, cls: x.cls, sentence: x.sentence })),
    diagnostic: diag,
  };
}

/** Apply fixes to texts. files: Map(path → text). Returns Map(path → newText) for changed files. */
export function applyFixes(diagnostics, files) {
  const byPath = new Map();
  for (const d of diagnostics) if (d.fix) { if (!byPath.has(d.fix.path)) byPath.set(d.fix.path, []); byPath.get(d.fix.path).push(d.fix); }
  const out = new Map();
  for (const [path, fixes] of byPath) {
    let text = files.get(path);
    if (text === undefined) continue;
    fixes.sort((a, b) => b.start - a.start);
    let lastStart = Infinity;
    for (const fx of fixes) {
      if (fx.end > lastStart) continue; // overlapping edits: keep the later one only
      text = text.slice(0, fx.start) + fx.newText + text.slice(fx.end);
      lastStart = fx.start;
    }
    out.set(path, text);
  }
  return out;
}

export { readings, supports };
