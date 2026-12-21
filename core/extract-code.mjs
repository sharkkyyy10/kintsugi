// Facts from source code: constants, environment defaults, defaults in signatures.
// Comments are returned as prose segments, linked to the definition they annotate. Pure.

import { keyTokens, kindHint, splitIdentifier } from "./text.mjs";
import { parseQuantity, lookupUnit } from "./units.mjs";
import { lineAt, NULLISH, selfNamed, LABEL_KEY, namesNothing } from "./extract-config.mjs";
import { weightOf } from "./reliability.mjs";

export const CODE_EXT = {
  js: "js", mjs: "js", cjs: "js", jsx: "js", ts: "js", tsx: "js", mts: "js", cts: "js",
  py: "py", go: "go", rs: "rs", java: "java", kt: "kt", kts: "kt", scala: "java", cs: "cs",
  c: "c", h: "c", cc: "c", cpp: "c", cxx: "c", hpp: "c", hh: "c", rb: "rb", php: "php", swift: "swift",
};

const QUANTITY_WORDS = /(timeout|ttl|interval|delay|retry|retries|backlog|queue|attempt|backoff|duration|expir|lifetime|limit|max|min|size|port|worker|concurrency|pool|threshold|capacity|quota|window|deadline|latency|batch|buffer|memory|age|idle|keepalive|grace|cooldown|debounce|throttle|level|depth|length|count|replica|rate|page)/i;

// ------------------------------------------------------------ expressions

const TIME_CALLS = [
  // [regex for the call with one argument group, seconds per unit]
  [/Duration::from_secs(?:_f64|_f32)?\s*\(([^()]*)\)/g, 1], [/Duration::from_millis\s*\(([^()]*)\)/g, 1e-3],
  [/Duration::from_micros\s*\(([^()]*)\)/g, 1e-6], [/Duration::from_nanos\s*\(([^()]*)\)/g, 1e-9],
  [/Duration::from_mins\s*\(([^()]*)\)/g, 60], [/Duration::from_hours\s*\(([^()]*)\)/g, 3600],
  [/Duration\.ofMillis\s*\(([^()]*)\)/g, 1e-3], [/Duration\.ofSeconds\s*\(([^()]*)\)/g, 1],
  [/Duration\.ofMinutes\s*\(([^()]*)\)/g, 60], [/Duration\.ofHours\s*\(([^()]*)\)/g, 3600], [/Duration\.ofDays\s*\(([^()]*)\)/g, 86400],
  [/TimeSpan\.FromMilliseconds\s*\(([^()]*)\)/g, 1e-3], [/TimeSpan\.FromSeconds\s*\(([^()]*)\)/g, 1],
  [/TimeSpan\.FromMinutes\s*\(([^()]*)\)/g, 60], [/TimeSpan\.FromHours\s*\(([^()]*)\)/g, 3600], [/TimeSpan\.FromDays\s*\(([^()]*)\)/g, 86400],
  [/(\d[\d_]*(?:\.\d+)?)\.milliseconds\b/g, 1e-3], [/(\d[\d_]*(?:\.\d+)?)\.seconds\b/g, 1],
  [/(\d[\d_]*(?:\.\d+)?)\.minutes\b/g, 60], [/(\d[\d_]*(?:\.\d+)?)\.hours\b/g, 3600], [/(\d[\d_]*(?:\.\d+)?)\.days\b/g, 86400],
];
const GO_UNITS = { Nanosecond: 1e-9, Microsecond: 1e-6, Millisecond: 1e-3, Second: 1, Minute: 60, Hour: 3600 };
const TIMEUNIT = { NANOSECONDS: 1e-9, MICROSECONDS: 1e-6, MILLISECONDS: 1e-3, SECONDS: 1, MINUTES: 60, HOURS: 3600, DAYS: 86400 };
const TD_KW = { weeks: 604800, days: 86400, hours: 3600, minutes: 60, seconds: 1, milliseconds: 1e-3, microseconds: 1e-6 };

/** Evaluate + - * / ( ) over numbers and known identifiers. Returns a number or null. */
export function evalArith(expr, symbols = {}) {
  const toks = [];
  const re = /\s*(?:(\d[\d_]*(?:\.\d+)?(?:[eE][-+]?\d+)?|\.\d+)[lLfFdDuU]*|([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)|(\*\*|[-+*/()]))/y;
  let m;
  let i = 0;
  const s = expr.trim();
  while (i < s.length) {
    re.lastIndex = i;
    m = re.exec(s);
    if (!m || m.index !== i) return null;
    i = re.lastIndex;
    if (m[1] !== undefined) toks.push({ n: Number(m[1].replace(/_/g, "")) });
    else if (m[2] !== undefined) {
      if (!(m[2] in symbols)) return null;
      toks.push({ n: symbols[m[2]] });
    } else toks.push({ o: m[3] });
    while (i < s.length && /\s/.test(s[i])) i++;
  }
  let p = 0;
  const peek = () => toks[p];
  function primary() {
    const t = toks[p++];
    if (!t) throw 0;
    if (t.n !== undefined) return t.n;
    if (t.o === "(") { const v = add(); if (!toks[p] || toks[p++].o !== ")") throw 0; return v; }
    if (t.o === "-") return -primary();
    if (t.o === "+") return primary();
    throw 0;
  }
  function pow() { let v = primary(); while (peek() && peek().o === "**") { p++; v = v ** primary(); } return v; }
  function mul() { let v = pow(); while (peek() && (peek().o === "*" || peek().o === "/")) { const o = toks[p++].o; const r = pow(); v = o === "*" ? v * r : v / r; } return v; }
  function add() { let v = mul(); while (peek() && (peek().o === "+" || peek().o === "-")) { const o = toks[p++].o; const r = mul(); v = o === "+" ? v + r : v - r; } return v; }
  try {
    const v = add();
    if (p !== toks.length || !Number.isFinite(v)) return null;
    return v;
  } catch { return null; }
}

/**
 * Evaluate a constant's right-hand side.
 * Returns {kind:"time", seconds} | {kind:"number", value} | {kind:"quantity", q} | {kind:"string", value} | null.
 */
export function evalExpr(expr, symbols = {}) {
  let e = expr.trim().replace(/[;,]\s*$/, "").trim();
  if (!e) return null;
  const str = /^(?:[a-z]?["'`])(.*)["'`]$/.exec(e);
  if (str && !/["'`]/.test(str[1])) {
    const q = parseQuantity(str[1]);
    if (q && q.kind !== "number") return { kind: "quantity", q };
    return { kind: "string", value: str[1] };
  }
  const msCall = /^ms\(\s*["'`]([^"'`]+)["'`]\s*\)$/.exec(e);
  if (msCall) {
    const q = parseQuantity(msCall[1].replace(/\s+/g, " ")) || parseQuantity(msCall[1].replace(/\s+/g, ""));
    if (q && q.kind === "time") return { kind: "time", seconds: q.value };
  }
  let time = false;
  const td = /^(?:datetime\.)?timedelta\((.*)\)$/.exec(e);
  if (td) {
    let total = 0;
    for (const part of td[1].split(",")) {
      const kv = /^\s*(\w+)\s*=\s*(.+?)\s*$/.exec(part);
      if (!kv || !TD_KW[kv[1]]) return null;
      const v = evalArith(kv[2], symbols);
      if (v === null) return null;
      total += v * TD_KW[kv[1]];
    }
    return { kind: "time", seconds: total };
  }
  for (const [re, f] of TIME_CALLS) {
    e = e.replace(re, (_, inner) => {
      const v = evalArith(inner, symbols);
      if (v === null) return "NaN_";
      time = true;
      return String(v * f);
    });
  }
  e = e.replace(/TimeUnit\.(\w+)\.to(Millis|Seconds|Minutes|Hours|Nanos|Micros)\s*\(([^()]*)\)/g, (_, unit, _to, inner) => {
    const v = evalArith(inner, symbols);
    if (v === null || !TIMEUNIT[unit]) return "NaN_";
    time = true;
    return String(v * TIMEUNIT[unit]);
  });
  e = e.replace(/time\.Duration\s*\(([^()]*)\)/g, "($1)");
  e = e.replace(/\btime\.(Nanosecond|Microsecond|Millisecond|Second|Minute|Hour)\b/g, (_, u) => { time = true; return String(GO_UNITS[u]); });
  if (/NaN_/.test(e)) return null;
  const v = evalArith(e, symbols);
  if (v === null) return null;
  return time ? { kind: "time", seconds: v } : { kind: "number", value: v };
}

// ------------------------------------------------------------ definitions

function defPatterns(lang) {
  const id = String.raw`[A-Za-z_$][\w$]*`;
  switch (lang) {
    case "js": return [
      new RegExp(String.raw`^\s*(?:export\s+)?(?:const|let|var)\s+(${id})\s*(?::\s*[^=]+?)?\s*=\s*(.+?)\s*;?\s*$`),
      new RegExp(String.raw`^\s*(?:(?:public|private|protected|static|readonly)\s+)+(${id})\s*(?::\s*[^=]+?)?\s*=\s*(.+?)\s*;?\s*$`),
    ];
    case "py": return [
      new RegExp(String.raw`^(${id})\s*(?::\s*[\w\[\], .|]+?)?\s*=\s*(.+?)\s*$`),
      new RegExp(String.raw`^\s+(${id})\s*:\s*[\w\[\], .|]+?\s*=\s*(.+?)\s*$`),
    ];
    case "go": return [
      new RegExp(String.raw`^\s*(?:const|var)\s+(${id})(?:\s+[\w.*\[\]]+)?\s*=\s*(.+?)\s*$`),
      new RegExp(String.raw`^\s+(${id})(?:\s+[\w.*\[\]]+)?\s*=\s*(.+?)\s*$`),
    ];
    case "rs": return [new RegExp(String.raw`^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+(${id})\s*:\s*[^=]+?=\s*(.+?)\s*;\s*$`)];
    case "java": case "cs": case "kt": case "swift": case "php": return [
      new RegExp(String.raw`^\s*(?:(?:public|private|protected|internal|static|final|const|readonly|override)\s+)+(?:[\w<>\[\],.?]+\s+)?(${id})\s*(?::\s*[\w<>?.]+)?\s*=\s*(.+?)\s*;?\s*$`),
      new RegExp(String.raw`^\s*(?:const\s+val|val|let)\s+(${id})\s*(?::\s*[\w<>?.]+)?\s*=\s*(.+?)\s*;?\s*$`),
      new RegExp(String.raw`^\s*define\(\s*['"](${id})['"]\s*,\s*(.+?)\s*\)\s*;\s*$`),
    ];
    case "c": return [
      new RegExp(String.raw`^\s*#\s*define\s+(${id})\s+(.+?)\s*$`),
      new RegExp(String.raw`^\s*(?:static\s+)?(?:constexpr|const)\s+[\w:<>]+\s+(${id})\s*=\s*(.+?)\s*;\s*$`),
    ];
    case "rb": return [new RegExp(String.raw`^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.+?)\s*$`)];
    default: return [];
  }
}

const ENV_DEFAULTS = [
  /process\.env\.([A-Z_][A-Z0-9_]*)\s*(?:\|\||\?\?)\s*((?:[^\s);,]+)(?:[ \t]*(?!\/\/|\/\*)[-+*/][ \t]*(?:[^\s);,]+))*)/g,
  /process\.env\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\]\s*(?:\|\||\?\?)\s*((?:[^\s);,]+)(?:[ \t]*(?!\/\/|\/\*)[-+*/][ \t]*(?:[^\s);,]+))*)/g,
  /os\.(?:environ\.get|getenv)\(\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*,\s*(?:default\s*=\s*)?([^\s),]+)\s*\)/g,
  /Deno\.env\.get\(\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\)\s*(?:\|\||\?\?)\s*((?:[^\s);,]+)(?:[ \t]*(?!\/\/|\/\*)[-+*/][ \t]*(?:[^\s);,]+))*)/g,
  /ENV\.fetch\(\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*,\s*([^\s),]+)\s*\)/g,
];

function looksConstantName(name, lang, { indented = false, field = false } = {}) {
  if (/^[A-Z][A-Z0-9_]*$/.test(name) && /[A-Z]/.test(name) && name.length > 1) return true;
  if (!QUANTITY_WORDS.test(name)) return false;
  if (lang === "go" || lang === "rs" || lang === "c") return true;
  return field || !indented;
}

/** Strip a trailing line comment from a code line (outside strings). */
function codePart(line, lang) {
  const marks = lang === "py" || lang === "rb" ? ["#"] : lang === "php" ? ["//", "#"] : ["//"];
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === "\\") { i++; continue; } if (c === q) q = null; continue; }
    if (c === '"' || c === "'" || c === "`") { q = c; continue; }
    for (const mk of marks) if (line.startsWith(mk, i)) return { code: line.slice(0, i), comment: i };
    if (line.startsWith("/*", i) && lang !== "py" && lang !== "rb") return { code: line.slice(0, i), comment: i };
  }
  return { code: line, comment: -1 };
}

/**
 * Extract facts and comment segments from a code file.
 * Returns {facts, segments} where segments are prose spans {text, start, cls:"comment", adjacentKey?}.
 */
export function extractCode(file, lang) {
  const { text, path } = file;
  const lines = text.split("\n");
  const facts = [];
  const symbols = {};
  const patterns = defPatterns(lang);
  const defLines = new Map(); // line → fact index
  let offset = 0;
  let inBlockComment = false;
  let pyDoc = null;
  const lineOffsets = [];
  for (const l of lines) { lineOffsets.push(offset); offset += l.length + 1; }
  const timeScales = lang === "js" ? [1e-3, 1, 60] : [1, 1e-3, 60];
  let goConstBlock = false;

  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln].replace(/\r$/, "");
    if (inBlockComment) { if (line.includes("*/")) inBlockComment = false; continue; }
    if (lang === "py") {
      if (pyDoc) { if (line.includes(pyDoc)) pyDoc = null; continue; }
      const d = /^\s*[rbuRBU]?("""|''')/.exec(line);
      if (d && !line.slice(d.index + d[0].length).includes(d[1])) { pyDoc = d[1]; continue; }
    }
    const { code } = codePart(line, lang);
    if (/^\s*\/\*/.test(code) && !code.includes("*/") && lang !== "py") { inBlockComment = true; continue; }
    if (lang === "go") {
      if (/^\s*(const|var)\s*\(\s*$/.test(code)) { goConstBlock = true; continue; }
      if (goConstBlock && /^\s*\)\s*$/.test(code)) { goConstBlock = false; continue; }
    }
    const pats = lang === "go" && !goConstBlock ? patterns.slice(0, 1) : patterns;
    let matched = null;
    let patIdx = -1;
    for (let k = 0; k < pats.length; k++) {
      const m = pats[k].exec(code);
      if (m) { matched = m; patIdx = k; break; }
    }
    const isField = (lang === "py" && patIdx === 1) || (lang === "js" && patIdx === 1);
    if (lang === "py" && matched && /^\s/.test(code) && !QUANTITY_WORDS.test(matched[1])) matched = null;
    if (matched) {
      const [, name, rhsRaw] = matched;
      const rhs = rhsRaw.replace(/\s*(?:\/\/|#).*$/, "");
      const ev = evalExpr(rhs, symbols);
      if (ev && ev.kind === "number") symbols[name] = ev.value;
      else if (ev && ev.kind === "time") symbols[name] = ev.seconds;
      if (ev && looksConstantName(name, lang, { indented: /^\s/.test(code), field: isField })) {
        const vStart = lineOffsets[ln] + line.indexOf(rhs, line.indexOf(name) + name.length);
        const fact = buildFact(name, ev, rhs, { path, line: ln, start: vStart, end: vStart + rhs.length }, timeScales, { public: isPublic(lang, name, code) && (lang !== "py" || !/^\s/.test(code) || isField) });
        if (fact) { defLines.set(ln, facts.length); facts.push(fact); }
      }
    }
    // destructuring and keyword defaults: { timeout = 30000 } = opts, def f(timeout=30)
    if (lang === "js" && /\{[^}]*=\s*\d[^}]*\}\s*=/.test(code)) {
      for (const m of code.matchAll(/\b([a-zA-Z_$][\w$]*)\s*=\s*(\d[\d_]*(?:\.\d+)?(?:\s*\*\s*\d[\d_]*)*)/g)) {
        const ev = evalExpr(m[2], symbols);
        const s = lineOffsets[ln] + m.index + m[0].indexOf(m[2]);
        const f = ev && buildFact(m[1], ev, m[2], { path, line: ln, start: s, end: s + m[2].length }, timeScales, { weak: !QUANTITY_WORDS.test(m[1]) });
        if (f) { defLines.set(ln, facts.length); facts.push(f); }
      }
    }
    if (lang === "py" && /^\s*(?:async\s+)?def\s/.test(code)) {
      for (const m of code.matchAll(/\b([a-z_][\w]*)\s*(?::\s*[\w\[\], .|]+?)?\s*=\s*(\d[\d_]*(?:\.\d+)?(?:\s*\*\*?\s*\d[\d_]*(?:\.\d+)?)*|'[\w.:/@+-]{1,40}'|"[\w.:/@+-]{1,40}")(?=\s*[,)])/g)) { // chunk_size=2**16, mode='fifo'
        const ev = evalExpr(m[2], symbols);
        const s = lineOffsets[ln] + m.index + m[0].lastIndexOf(m[2]);
        const f = ev && buildFact(m[1], ev, m[2], { path, line: ln, start: s, end: s + m[2].length }, timeScales, { weak: !QUANTITY_WORDS.test(m[1]) });
        if (f) facts.push(f);
      }
    }
    for (const re of ENV_DEFAULTS) {
      re.lastIndex = 0;
      for (const m of code.matchAll(re)) {
        const raw = m[2].replace(/^\(+/, "");
        const ev = evalExpr(raw, symbols);
        if (!ev) continue;
        const s = lineOffsets[ln] + m.index + m[0].lastIndexOf(m[2]);
        const f = buildFact(m[1], ev, raw, { path, line: ln, start: s, end: s + raw.length }, timeScales);
        if (f) facts.push(f);
      }
    }
  }
  extractBlocks(lines, lineOffsets, lang, path, symbols, facts, defLines, timeScales);
  return { facts, segments: commentSegments(text, lang, lineOffsets, defLines, facts) };
}

/** Go flag sets: f.DurationVar(&cfg.MaxChunkAge, "ingester.max-chunk-age", 2*time.Hour, "…"). */
const GO_FLAG = /\b(?:f|fs|flags?|flagSet|cmd\.(?:Persistent)?Flags\(\))\.(?:Int|Int64|Uint|Uint64|Duration|Float64)(?:Var)?P?\(\s*(?:&([\w.]+)\s*,\s*)?(\w+(?:\([^()]*\))?\s*\+\s*)?"([\w.-]+)"\s*,\s*(?:"\w?"\s*,\s*)?((?:[^,()]|\([^()]*\))+?)\s*,/g;

const OPTION_FALLBACK = [
  /\b(?:options|opts|option|config|cfg|conf|settings|params|args|props|init|defaults)\??\.([A-Za-z_$][\w$]*)\s*(?:\|\||\?\?)\s*((?:[^\s);,]+)(?:[ \t]*(?!\/\/|\/\*)[-+*/][ \t]*(?:[^\s);,]+))*)/g,
  /\b(?:options|opts|config|cfg|settings|params|kwargs|kw|self\.\w+)\.get\(\s*["']([A-Za-z_][\w-]*)["']\s*,\s*([^\s),]+)\s*\)/g,
  /add_argument\(\s*["']--?([\w-]+)["'][^)\n]*?\bdefault\s*=\s*([^,)\s]+)/g,
  /(?:click|typer)\.[Oo]ption\(\s*["']--?([\w-]+)["'][^)\n]*?\bdefault\s*=\s*([^,)\s]+)/g,
  /\bflag\.(?:Int|Duration|Float64|Uint|Int64)(?:Var)?\(\s*(?:&[\w.]+\s*,\s*)?"([\w-]+)"\s*,\s*([^,]+?)\s*,/g,
];

/**
 * Defaults that live inside blocks: object literals ({ connectTimeout: 10000 }), Go struct literals
 * (Timeout: 5 * time.Second), multi-line Python signatures (timeout: float = 5.0), option fallbacks
 * (options.timeout ?? 30000), and CLI flag defaults. Only names that look like quantities are kept.
 */
function extractBlocks(lines, lineOffsets, lang, path, symbols, facts, defLines, timeScales) {
  const stack = []; // {name, public, depth, trusted}
  let depth = 0;
  let inSig = null; // python multi-line signature
  let fn = ""; // name of the function we are in (approximate)
  const DEFAULTISH = /default|preset|fallback/i;
  const seen = new Set(facts.map((f) => `${f.line}:${f.key}`));
  const add = (name, rhsRaw, ln, col, pub, prefix) => {
    const rhs = rhsRaw.replace(/[,\s]+$/, "");
    const weak = !QUANTITY_WORDS.test(name) && !/^[A-Z][A-Z0-9_]+$/.test(name); // kept only if some doc names it
    const ev = evalExpr(rhs.replace(/\s*(?:\/\/|#).*$/, ""), symbols);
    if (!ev) return;
    const key = prefix ? `${prefix}.${name}` : name;
    if (seen.has(`${ln}:${key}`) || seen.has(`${ln}:${name}`)) return;
    const start = lineOffsets[ln] + col;
    const f = buildFact(key, ev, rhs, { path, line: ln, start, end: start + rhs.length }, timeScales, { public: pub || (lang === "go" && /^[A-Z]/.test(name)), weak });
    if (!f) return;
    seen.add(`${ln}:${key}`);
    defLines.set(ln, facts.length);
    facts.push(f);
  };
  for (let ln = 0; ln < lines.length; ln++) {
    const raw = lines[ln].replace(/\r$/, "");
    const { code } = codePart(raw, lang);
    const t = code.trim();
    if (!t) continue;
    const fm = /^\s*(?:export\s+)?(?:async\s+)?(?:func(?:\s*\([^)]*\))?|function|def|fn|pub\s+fn)\s+([A-Za-z_$][\w$]*)/.exec(code);
    if (fm) fn = fm[1];
    // python: multi-line def signatures
    if (lang === "py") {
      const d = /^\s*(?:async\s+)?def\s+(\w+)\s*\((.*)$/.exec(code);
      if (d && !/\)\s*(->.*)?:\s*$/.test(code)) { inSig = { pub: !d[1].startsWith("_") || d[1] === "__init__" }; continue; }
      if (inSig) {
        const m = /^\s*(\w+)\s*(?::\s*[^=]+?)?\s*=\s*(.+?)\s*,?\s*$/.exec(code);
        if (m && !/^\)/.test(t)) add(m[1], m[2].replace(/,\s*$/, ""), ln, raw.indexOf(m[2]), inSig.pub && !m[1].startsWith("_"), null);
        if (/^\)|\)\s*(->.*)?:\s*$/.test(t)) inSig = null;
        continue;
      }
    }
    // property lines inside a literal block
    if (stack.length && stack[stack.length - 1].trusted) {
      const m = /^\s*(["']?)([A-Za-z_$][\w$-]*)\1\s*(?::|=(?!=))\s*(.+?)\s*,?\s*$/.exec(code);
      if (m && !/^(const|let|var|def|return|if|for|while|case|func|type|import|export)$/.test(m[2]) && !/[{(\[]\s*$/.test(m[3])) {
        const top = stack[stack.length - 1];
        add(m[2], m[3].replace(/,\s*$/, ""), ln, raw.indexOf(m[3], raw.indexOf(m[2]) + m[2].length), top.public, top.prefix);
      }
    }
    // option fallbacks and CLI defaults anywhere
    for (const re of OPTION_FALLBACK) {
      re.lastIndex = 0;
      for (const m of code.matchAll(re)) add(m[1].replace(/-/g, "_"), m[2], ln, raw.indexOf(m[2], m.index), true, null);
    }
    if (lang === "go") for (const m of code.matchAll(GO_FLAG)) {
      // under a prefix known only at run time, the struct field says more than the flag's tail
      const name = m[2] && m[1] ? m[1].split(".").pop() : m[3].replace(/^[.-]+/, "");
      add(name.replace(/-/g, "_"), m[4], ln, m.index + m[0].lastIndexOf(m[4]), true, null); // the default, not a digit inside the flag's name
    }
    // Go defaults set on a config struct: func (c *Config) RegisterFlags(…) { c.MaxBlockBytes = 100 << 30 }
    if (lang === "go" && /default|register|^new/i.test(fn)) {
      const m = /^\s*(?:cfg|c|conf|config|o|opts|options)\.((?:[A-Z]\w*\.)*[A-Z]\w*)\s*=\s*([^=].*?)\s*$/.exec(code);
      if (m) add(m[1], m[2], ln, raw.indexOf(m[2], raw.indexOf("=")), true, null);
    }
    // track block nesting
    const opens = (code.match(/[{(\[]/g) || []).length, closes = (code.match(/[})\]]/g) || []).length;
    const opener = /(?:(?:export\s+)?(?:const|let|var|static|val|final|public|private)?\s*([A-Za-z_$][\w$]*)\s*(?::\s*[\w<>\[\].?|]+)?\s*(?:=|:)\s*|([A-Za-z_$][\w$]*)\s*=\s*&?[A-Za-z_.]*|return\s+&?[A-Za-z_.]*)\s*[{(\[]\s*$/.exec(code);
    for (let k = 0; k < closes - (opener ? 0 : Math.max(0, opens - closes) ? 0 : 0) && stack.length && depth > 0; k++) {
      depth--;
      while (stack.length && stack[stack.length - 1].depth > depth) stack.pop();
    }
    if (opener) {
      depth++;
      const name = opener[1] || opener[2] || "";
      const parent = stack[stack.length - 1];
      const ownTokens = keyTokens(name).tokens;
      const isProperty = parent && !/^\s*(?:export\s+)?(?:const|let|var)\b/.test(code);
      const prefix = isProperty && name ? [parent.prefix, name].filter(Boolean).join(".") : ownTokens.length ? name : "";
      const topConst = !parent && /(default|config|option|setting|preset|limit)/i.test(name);
      const trusted = (parent && parent.trusted) || DEFAULTISH.test(name) || DEFAULTISH.test(fn) || topConst;
      stack.push({ depth, public: /^\s*export\b/.test(code) || /default|config|option|setting|param/i.test(name) || (parent && parent.public) || lang === "go" && /^[A-Z]/.test(name), prefix, trusted });
      for (let k = 1; k < opens - closes; k++) depth++;
    } else {
      depth += Math.max(0, opens - closes);
    }
  }
}

/** Names that label codes and enumerations, not quantities a doc would state. */
const CODE_NAME = /^(er|error|err|code|status|reason|opcode|flag|mask|bit|state|type|kind|id|index|offset|magic|signal|errno|exit|enum|mode|level|op|cmd|command|event|tag|header|field|version|major|minor|patch|revision)$/;

function isPublic(lang, name, line) {
  switch (lang) {
    case "js": return /^\s*export\b/.test(line) || (/\bstatic\b/.test(line) && !/\b(private|protected)\b|#/.test(line));
    case "py": return !name.startsWith("_");
    case "go": return /^[A-Z]/.test(name);
    case "rs": return /^\s*pub\b/.test(line);
    case "java": case "cs": case "swift": case "php": return /\bpublic\b/.test(line) || /^\s*define\(/.test(line);
    case "kt": return !/\b(private|internal|protected)\b/.test(line);
    default: return true;
  }
}

function buildFact(name, ev, raw, at, timeScales, extra = {}) {
  const kt = keyTokens(name);
  if (!kt.tokens.length || namesNothing(kt.tokens)) return null;
  // MIB = 1048576 and MILLISECONDS = 1000 define a unit; DAYS = 7 is a setting
  if (ev.kind === "number" && /^_?(?:(?:bytes_?(?:per|in)_?)?(?:[kmgt]i?b|(?:kilo|mega|giga|kibi|mebi|gibi)bytes?)|(?:(?:nano|micro|milli)?seconds?|minutes?|hours?|days?|weeks?))$/i.test(name) && [60, 24, 7, 1000, 1e6, 1e9, 3600, 86400, 604800, 1024, 1048576, 1073741824, 1e3 * 60].includes(ev.value)) return null;
  if (ev.kind === "number" && !kt.unitHint && kt.tokens.some((t) => CODE_NAME.test(t))) return null;
  if ((ev.kind === "number" && (ev.value === 0 || ev.value === -1)) || (ev.kind === "time" && ev.seconds <= 0)) return null; // 0 and -1 mean "off", "auto" or "unlimited"
  const base = { key: name, tokens: kt.tokens, role: kt.role, raw, ...at, cls: "code", weight: weightOf("code"), isDefault: true, public: extra.public !== false, ...(extra.weak ? { weak: true } : {}) };
  if (ev.kind === "time") return { ...base, kind: "time", lo: ev.seconds, hi: ev.seconds };
  if (ev.kind === "quantity") return { ...base, kind: ev.q.kind, lo: ev.q.lo, hi: ev.q.hi, unit: ev.q.unit };
  if (ev.kind === "string") {
    if (ev.value.length > 40 || !/^[A-Za-z][\w.:/@+-]*$/.test(ev.value) || /^https?:/.test(ev.value) || NULLISH.test(ev.value) || selfNamed(name, ev.value) || LABEL_KEY.test(splitIdentifier(name).join("_"))) return null;
    return { ...base, kind: "enum", value: ev.value };
  }
  const v = ev.value;
  if (kt.unitHint) {
    const u = lookupUnit(kt.unitHint, { compact: true });
    if (u) return { ...base, kind: u.kind, lo: v * u.factor, hi: v * u.factor, unit: u };
  }
  const hint = kindHint(kt.tokens, kt.raw);
  if (hint === "time") return { ...base, kind: "time", lo: v, hi: v, scales: timeScales };
  if (hint === "data") return { ...base, kind: "data", lo: v, hi: v, scales: [1] };
  return { ...base, kind: "number", lo: v, hi: v };
}

/** Comments as prose segments. Markers are blanked so offsets stay exact. */
function commentSegments(text, lang, lineOffsets, defLines, facts) {
  const segs = [];
  const lines = text.split("\n");
  const hash = lang === "py" || lang === "rb";
  const blank = (s) => s.replace(/[^\n]/g, " ");
  let block = null;
  const flush = () => {
    if (!block) return;
    const nextDef = defLines.has(block.endLine + 1) ? facts[defLines.get(block.endLine + 1)] : null;
    segs.push({ text: block.text, start: block.start, cls: "comment", adjacentKey: nextDef ? nextDef.key : null, adjacentLine: nextDef ? nextDef.line : null });
    block = null;
  };
  let inBlock = false;
  let pyDoc = null;
  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln];
    const off = lineOffsets[ln];
    if (pyDoc) {
      const end = line.indexOf(pyDoc);
      const body = end >= 0 ? line.slice(0, end) + blank(line.slice(end)) : line;
      appendBlock(off, body, ln);
      if (end >= 0) { pyDoc = null; flush(); }
      continue;
    }
    if (inBlock) {
      const end = line.indexOf("*/");
      let body = end >= 0 ? line.slice(0, end) + blank(line.slice(end)) : line;
      body = body.replace(/^(\s*)\*/, (m, sp) => sp + " ");
      appendBlock(off, body, ln);
      if (end >= 0) { inBlock = false; flush(); }
      continue;
    }
    if (lang === "py") {
      const d = /^(\s*)[rbuRBU]?("""|''')/.exec(line);
      if (d) {
        const rest = line.slice(d[0].length);
        const close = rest.indexOf(d[2]);
        const body = blank(line.slice(0, d[0].length)) + (close >= 0 ? rest.slice(0, close) + blank(rest.slice(close)) : rest);
        flush();
        appendBlock(off, body, ln);
        if (close >= 0) flush(); else pyDoc = d[2];
        continue;
      }
    }
    const { code, comment } = codePart(line, lang);
    if (comment < 0) { flush(); continue; }
    const isBlock = line.startsWith("/*", comment);
    const markerLen = isBlock ? 2 : hash && line[comment] === "#" ? 1 : 2;
    let body = blank(line.slice(0, comment + markerLen)) + line.slice(comment + markerLen);
    if (isBlock) {
      const end = line.indexOf("*/", comment + 2);
      if (end >= 0) body = body.slice(0, end) + blank(body.slice(end));
      else inBlock = true;
      body = body.replace(/^(\s*)\*/, (m, sp) => sp + " ");
    }
    if (code.trim()) {
      // trailing comment: annotates this line's definition
      flush();
      const def = defLines.has(ln) ? facts[defLines.get(ln)] : null;
      segs.push({ text: body, start: off, cls: "comment", adjacentKey: def ? def.key : null, adjacentLine: def ? def.line : null });
      continue;
    }
    appendBlock(off, body, ln);
    if (!inBlock) { /* line comment continues the block */ }
  }
  flush();
  return segs;

  function appendBlock(off, body, ln) {
    if (!block) block = { start: off, text: "", endLine: ln, lastOff: off };
    const gap = off - (block.start + block.text.length);
    block.text += " ".repeat(Math.max(0, gap)) + body;
    block.endLine = ln;
  }
}
