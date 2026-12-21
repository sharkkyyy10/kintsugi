// Structured facts from configuration files. Pure.
// Each parser returns entries {path: string[], raw, start, end, line, type}
// where start/end are character offsets of the value in the file text.

import { keyTokens, kindHint, isStop, splitIdentifier } from "./text.mjs";
import { parseQuantity, lowestVersion, versionSpan, VERSION_INF, lookupUnit } from "./units.mjs";
import { weightOf } from "./reliability.mjs";

export function lineAt(text, offset) {
  let line = 0;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function lineStarts(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) starts.push(i + 1);
  return starts;
}

// ---------------------------------------------------------------- JSON with offsets

export function parseJsonEntries(text) {
  const out = [];
  let i = 0;
  const n = text.length;
  const ws = () => { while (i < n && /[\s]/.test(text[i])) i++; if (text[i] === "/" && text[i + 1] === "/") { while (i < n && text[i] !== "\n") i++; ws(); } };
  const str = () => {
    const s = ++i;
    while (i < n && text[i] !== '"') { if (text[i] === "\\") i++; i++; }
    const raw = text.slice(s, i);
    i++;
    try { return JSON.parse(`"${raw}"`); } catch { return raw; }
  };
  const value = (path, depth) => {
    ws();
    if (depth > 40) throw new Error("too deep");
    const c = text[i];
    if (c === "{") {
      i++;
      ws();
      if (text[i] === "}") { i++; return; }
      while (i < n) {
        ws();
        if (text[i] !== '"') throw new Error("key");
        const k = str();
        ws();
        if (text[i] !== ":") throw new Error("colon");
        i++;
        value([...path, k], depth + 1);
        ws();
        if (text[i] === ",") { i++; ws(); if (text[i] === "}") { i++; return; } continue; }
        if (text[i] === "}") { i++; return; }
        throw new Error("object");
      }
    } else if (c === "[") {
      i++;
      ws();
      if (text[i] === "]") { i++; return; }
      let k = 0;
      while (i < n) {
        value([...path, k < 64 ? "[]" : "[]+"], depth + 1);
        k++;
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "]") { i++; return; }
        throw new Error("array");
      }
    } else if (c === '"') {
      const s = i;
      const v = str();
      if (!path.includes("[]+")) out.push({ path, raw: v, start: s + 1, end: i - 1, type: "string" });
    } else {
      const s = i;
      while (i < n && /[^,\]}\s]/.test(text[i])) i++;
      const raw = text.slice(s, i);
      const type = raw === "true" || raw === "false" ? "bool" : raw === "null" ? "null" : "number";
      if (!path.includes("[]+")) out.push({ path, raw, start: s, end: i, type });
    }
  };
  try { value([], 0); } catch { return out; }
  return out;
}

// ---------------------------------------------------------------- YAML (the subset configs use)

function stripYamlComment(v) {
  let q = null;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === "#" && (i === 0 || /\s/.test(v[i - 1]))) return v.slice(0, i);
  }
  return v;
}

function unquote(raw) {
  const t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return { v: t.slice(1, -1), q: 1 };
  return { v: t, q: 0 };
}

export function parseYamlEntries(text) {
  const out = [];
  const starts = lineStarts(text);
  const lines = text.split("\n");
  let stack = []; // {indent, key}
  let blockIndent = -1;
  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln].replace(/\r$/, "");
    if (/^---\s*$/.test(line) || /^\.\.\.\s*$/.test(line)) { stack = []; blockIndent = -1; continue; }
    if (!line.trim() || /^\s*#/.test(line)) continue;
    let indent = line.length - line.trimStart().length;
    if (blockIndent >= 0) { if (indent > blockIndent) continue; blockIndent = -1; }
    let body = line.slice(indent);
    let col = indent;
    let listItem = false;
    while (body.startsWith("- ") || body === "-") {
      listItem = true;
      body = body.slice(2);
      col += 2;
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      stack.push({ indent, key: "[]" });
      indent = col;
    }
    const m = /^("[^"]*"|'[^']*'|[^:#{}\[\],&*!|>'"%@`][^:#]*?)\s*:(?:\s+|$)(.*)$/.exec(body);
    if (!m) {
      if (listItem && body.trim()) {
        const val = stripYamlComment(body);
        const { v } = unquote(val);
        const s = starts[ln] + col + val.indexOf(val.trim());
        out.push({ path: stack.map((x) => x.key), raw: v, start: s, end: s + val.trim().length, line: ln, type: scalarType(v) });
      }
      continue;
    }
    const key = unquote(m[1]).v;
    while (stack.length && stack[stack.length - 1].indent >= indent && !(listItem && stack[stack.length - 1].key === "[]" && stack[stack.length - 1].indent < indent)) stack.pop();
    const rest = stripYamlComment(m[2]);
    const path = [...stack.map((x) => x.key), key];
    if (!rest.trim()) { stack.push({ indent, key }); continue; }
    const tv = rest.trim();
    if (/^[|>][-+0-9]*$/.test(tv)) { blockIndent = indent; continue; }
    if (/^[&*]/.test(tv)) continue;
    const valueCol = col + body.indexOf(m[2], m[1].length);
    const { v } = unquote(tv);
    const s = starts[ln] + valueCol + m[2].indexOf(tv);
    out.push({ path, raw: v, start: s, end: s + tv.length, line: ln, type: scalarType(v), flow: tv.startsWith("[") });
  }
  return out;
}

function scalarType(v) {
  if (/^(true|false|yes|no|on|off)$/i.test(v)) return "bool";
  if (/^(null|~)$/.test(v)) return "null";
  if (/^[-+]?(\d[\d_]*\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(v)) return "number";
  return "string";
}

// ---------------------------------------------------------------- TOML (tables, dotted keys, scalars)

export function parseTomlEntries(text) {
  const out = [];
  const starts = lineStarts(text);
  const lines = text.split("\n");
  let table = [];
  let inMulti = false;
  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln].replace(/\r$/, "");
    if (inMulti) { if (/("""|''')/.test(line)) inMulti = false; continue; }
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    let m;
    if ((m = /^\[\[\s*([^\]]+?)\s*\]\]/.exec(t))) { table = [...splitTomlKey(m[1]), "[]"]; continue; }
    if ((m = /^\[\s*([^\]]+?)\s*\]/.exec(t))) { table = splitTomlKey(m[1]); continue; }
    m = /^((?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')(?:\s*\.\s*(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*'))*)\s*=\s*(.*)$/.exec(t);
    if (!m) continue;
    let rest = m[2];
    if (/^("""|''')/.test(rest) && !/^("""|''').*\1/.test(rest)) { inMulti = true; continue; }
    rest = stripYamlComment(rest).trim();
    if (rest.startsWith("{")) continue;
    const { v } = unquote(rest);
    const lead = line.indexOf(m[2]);
    const s = starts[ln] + lead + m[2].indexOf(rest);
    out.push({ path: [...table, ...splitTomlKey(m[1])], raw: v, start: s, end: s + rest.length, line: ln, type: scalarType(v), flow: rest.startsWith("[") });
  }
  return out;
}

function splitTomlKey(k) {
  return k.match(/"[^"]*"|'[^']*'|[^.\s]+/g).map((p) => unquote(p).v);
}

// ---------------------------------------------------------------- env, ini, properties

export function parseKeyValueEntries(text, { sections = false } = {}) {
  const out = [];
  const starts = lineStarts(text);
  const lines = text.split("\n");
  let section = [];
  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln].replace(/\r$/, "");
    const t = line.trim();
    if (!t || t.startsWith("#") || t.startsWith(";") || t.startsWith("!")) continue;
    let m;
    if (sections && (m = /^\[([^\]]+)\]$/.exec(t))) { section = m[1].split(".").map((s) => s.trim()); continue; }
    m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*[=:]\s*(.*)$/.exec(t);
    if (!m) continue;
    const rest = stripYamlComment(m[2]).trim();
    const { v } = unquote(rest);
    const s = starts[ln] + line.indexOf(m[2]) + m[2].indexOf(rest);
    out.push({ path: [...section, m[1]], raw: v, start: s, end: s + rest.length, line: ln, type: scalarType(v) });
  }
  return out;
}

// ---------------------------------------------------------------- entries → facts

const RUNTIMES = { node: "node", nodejs: "node", python: "python", go: "go", golang: "go", rust: "rust", ruby: "ruby", java: "java", deno: "deno", bun: "bun" };

/** Build a version fact. role "min" = the lowest supported version; "used" = a version something runs on. */
export function versionFact(runtime, role, span, at, raw, cls = "manifest") {
  return {
    key: `${runtime} ${role === "min" ? "minimum version" : "version"}`,
    qkey: `runtime.${runtime}.min`,
    tokens: [runtime],
    role: "min",
    kind: "version",
    versionRole: role,
    lo: span.lo,
    hi: span.hi,
    raw,
    ...at,
    cls,
    weight: weightOf(cls),
    isDefault: true,
    public: true,
    scope: at.path.includes("/") && !/^\.github\//.test(at.path) ? at.path.slice(0, at.path.lastIndexOf("/") + 1) : "",
  };
}

/** "name: web" and "type: s3" label a thing; they are not settings a sentence could get wrong. */
export const LABEL_KEY = /(^|[._-])(name|id|type|kind|title|label|description|component|app|author|schema|imageid)$/i;
/** AND, OR, BY: names made only of function words identify nothing. */
export const namesNothing = (tokens) => tokens.every(isStop);

function entryLine(text, e) { return e.line ?? lineAt(text, e.start); }

/** Turn generic entries into quantity facts (numbers with units, versions) and enum facts. */
export const NULLISH = /^(null|undefined|none|nil|true|false|yes|no|n\/a)$/i;
const norm = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, "");
export function selfNamed(key, value) { return norm(key.split(".").pop()) === norm(value); }

export function entriesToFacts(entries, file, cls, { enums = true, isDefault = false } = {}) {
  const facts = [];
  for (const e of entries) {
    if (e.type === "null" || e.type === "bool") continue;
    const name = e.path.filter((p) => p !== "[]" && p !== "[]+").join(".");
    if (!name) continue;
    const kt = keyTokens(name);
    if (!kt.tokens.length || namesNothing(kt.tokens)) continue;
    const at = { path: file.path, line: entryLine(file.text, e), start: e.start, end: e.end };
    const raw = String(e.raw);
    if (e.flow) continue;
    const hint = kindHint(kt.tokens, kt.raw);
    const q = parseQuantity(raw, { hint });
    if (q) {
      let { kind, lo, hi } = q;
      if (q.value === 0 || q.value === -1) continue; // sentinels: off, auto, unlimited
      let scales = null;
      if (kind === "number" && kt.unitHint) {
        const u = lookupUnit(kt.unitHint, { compact: true });
        if (u) { kind = u.kind; lo *= u.factor; hi *= u.factor; }
      } else if (kind === "number" && hint && hint !== "number") {
        scales = hint === "time" ? [1, 1e-3, 60] : [1];
        kind = hint;
      }
      facts.push({ key: name, tokens: kt.tokens, role: kt.role, kind, lo, hi, raw, scales, unit: q.unit, ...at, cls, weight: weightOf(cls), isDefault, public: true });
      continue;
    }
    if (enums && e.type === "string" && !LABEL_KEY.test(splitIdentifier(name).join("_")) && !NULLISH.test(raw) && !selfNamed(name, raw) && raw.length <= 40 && /^[A-Za-z][\w.:/@+-]*$/.test(raw) && !/^(https?|ftp):/.test(raw)) {
      facts.push({ key: name, tokens: kt.tokens, role: kt.role, kind: "enum", value: raw, raw, ...at, cls, weight: weightOf(cls), isDefault, public: true });
    }
  }
  return facts;
}

/** Special-purpose manifests: runtime versions. */
export function manifestFacts(file) {
  const { path, text } = file;
  const base = path.split("/").pop();
  const facts = [];
  const at = (start, end) => ({ path, line: lineAt(text, start), start, end });
  if (base === "package.json") {
    for (const e of parseJsonEntries(text)) {
      if (e.path.length === 2 && e.path[0] === "engines" && RUNTIMES[e.path[1]]) {
        const lo = lowestVersion(e.raw);
        if (lo !== null) facts.push(versionFact(RUNTIMES[e.path[1]], "min", { lo, hi: lo }, at(e.start, e.end), e.raw));
      }
    }
  } else if (base === ".nvmrc" || base === ".node-version" || base === ".python-version") {
    const m = /v?(\d+(?:\.\d+){0,2})/.exec(text);
    const span = m && versionSpan(m[1]);
    if (span) facts.push(versionFact(base === ".python-version" ? "python" : "node", "used", span, at(m.index, m.index + m[0].length), m[0], "config"));
  } else if (base === ".tool-versions") {
    for (const m of text.matchAll(/^(nodejs|python|golang|rust|ruby|java)\s+v?(\d+(?:\.\d+){0,2})/gm)) {
      const span = versionSpan(m[2]);
      const s = m.index + m[0].indexOf(m[2]);
      if (span) facts.push(versionFact(RUNTIMES[m[1]], "used", span, at(s, s + m[2].length), m[2], "config"));
    }
  } else if (base === "go.mod") {
    const m = /^go\s+(\d+\.\d+(?:\.\d+)?)/m.exec(text);
    if (m) { const s = m.index + m[0].indexOf(m[1]); const sp = versionSpan(m[1]); facts.push(versionFact("go", "min", { lo: sp.lo, hi: sp.lo }, at(s, s + m[1].length), m[1])); }
  } else if (base === "pyproject.toml" || base === "Cargo.toml") {
    for (const e of parseTomlEntries(text)) {
      const k = e.path.join(".");
      if (k === "project.requires-python" || k === "tool.poetry.dependencies.python") {
        const lo = lowestVersion(e.raw.replace(/,/g, " "));
        if (lo !== null) facts.push(versionFact("python", "min", { lo, hi: lo }, at(e.start, e.end), e.raw));
      }
      if (k === "package.rust-version") {
        const sp = versionSpan(e.raw);
        if (sp) facts.push(versionFact("rust", "min", { lo: sp.lo, hi: sp.lo }, at(e.start, e.end), e.raw));
      }
    }
  } else if (/^Dockerfile/.test(base) || /\.dockerfile$/i.test(base)) {
    for (const m of text.matchAll(/^FROM\s+(?:--platform=\S+\s+)?(?:[\w.-]+\/)?(node|python|golang|rust|ruby|openjdk|eclipse-temurin|denoland\/deno|oven\/bun):v?(\d+(?:\.\d+){0,2})/gim)) {
      const rt = { openjdk: "java", "eclipse-temurin": "java", "denoland/deno": "deno", "oven/bun": "bun" }[m[1].toLowerCase()] || RUNTIMES[m[1].toLowerCase()];
      const span = versionSpan(m[2]);
      const s = m.index + m[0].lastIndexOf(m[2]);
      if (rt && span) facts.push(versionFact(rt, "used", span, at(s, s + m[2].length), m[2], "config"));
    }
  }
  if (/^\.github\/workflows\/.+\.ya?ml$/.test(path) && !/legacy|\beol\b|unsupported/i.test(base)) { // a legacy job tests old versions on purpose
    for (const e of parseYamlEntries(text)) {
      const last = e.path[e.path.length - 1];
      const m = /^(node|python|go|ruby|java)-version$/.exec(last || "");
      if (!m) continue;
      const rt = m[1];
      const values = e.flow ? [...e.raw.matchAll(/(?<![\w/.-])v?(\d+(?:\.\d+){0,2}(?:\.x)?)(?![\w.])/g)].map((x) => ({ v: x[1], off: e.start + x.index + x[0].indexOf(x[1]) })) : [{ v: e.raw, off: e.start }];
      for (const { v, off } of values) {
        const span = versionSpan(String(v).replace(/^v/, ""));
        if (span) facts.push(versionFact(rt, "used", span, at(off, off + String(v).length), v, "config"));
      }
    }
  }
  return facts;
}

export { VERSION_INF };
