// Defaults written down next to the thing they describe. Pure.
//
//   claims  a doc comment that states the default of a named option: JSDoc "@default 10000" above a property,
//           "@param {number} [opts.timeout=3000]", Python ":param timeout: … (default: 30)", Google style
//           "timeout (int): … Defaults to 30.", NumPy style "timeout : int, default 30".
//   facts   a default the code declares: JSON Schema / OpenAPI "default" beside a property, Go struct tags
//           default:"30s" and envDefault:"30s", pydantic Field(default=30), dataclass field(default=30),
//           argparse add_argument(..., default=30) spread over several lines.
//
// A claim is keyed by the option's name, so the engine binds it like a row of an option table.

import { keyTokens, kindHint } from "./text.mjs";
import { parseQuantity, lookupUnit } from "./units.mjs";
import { lineAt } from "./extract-config.mjs";
import { WEIGHTS, weightOf } from "./reliability.mjs";

const VALUE = String.raw`["'\`]?([-+]?\d[\d_,]*(?:\.\d+)?(?:\s*(?:\*\*?|×)\s*\d[\d_]*(?:\.\d+)?)*(?:\s*(?:ms|s|m|h|d|KB|MB|GB|KiB|MiB|GiB|kb|mb|gb|seconds?|minutes?|hours?|days?|bytes|milliseconds?)\b)?|[A-Za-z][\w.:/@+-]{0,39}(?<![.:])(?=["'\`]?\s*(?:$|[),;:\]]|\.(?:\s|$))))["'\`]?(?=[\s).,;:\]]|$)`; // a number with its unit, or one whole word ("all formats" is a phrase, not a value)

function quantityOf(name, raw) {
  const kt = keyTokens(name);
  if (!kt.tokens.length) return null;
  let text = String(raw).trim().replace(/[.,;:]+$/, ""); // "Defaults to None." and "Default: 305000."
  if (/^[-+]?\d/.test(text)) text = text.replace(/(\d)_(?=\d)/g, "$1"); // 1_000 is a number; read_uncommitted is a name
  const product = /^([-+]?\d[\d.]*(?:\s*(?:\*\*?|×)\s*\d[\d.]*)+)\s*(.*)$/.exec(text); // "10 * 1024 * 1024", "2**16"
  if (product) {
    const terms = product[1].split(/\s*(\*\*|\*|×)\s*/);
    let v = Number(terms[0]);
    for (let i = 1; i < terms.length; i += 2) v = terms[i] === "**" ? v ** Number(terms[i + 1]) : v * Number(terms[i + 1]);
    text = `${v}${product[2] ? " " + product[2] : ""}`;
  }
  const hint = kindHint(kt.tokens, kt.raw);
  let q = parseQuantity(text, { hint });
  if (q && q.kind === "number" && kt.unitHint) {
    const u = lookupUnit(kt.unitHint, { compact: true });
    if (u) q = { ...q, kind: u.kind, lo: q.lo * u.factor, hi: q.hi * u.factor, unit: u };
  }
  if (q && (q.value === 0 || q.value === -1)) return null; // off, auto or unlimited
  if (q) return { kind: q.kind, lo: q.lo, hi: q.hi, value: q.value, unit: q.unit, scales: q.kind === "number" && (hint === "time" || hint === "data") ? (hint === "time" ? [1, 1e-3, 60] : [1]) : undefined, kindOverride: q.kind === "number" && (hint === "time" || hint === "data") ? hint : null };
  if (/^[A-Za-z][\w.:/@+-]{0,39}$/.test(text) && !/^(null|undefined|none|nil|true|false|yes|no|empty|unset|n\/a)$/i.test(text) && !/^[A-Z][A-Z0-9_]{2,}$/.test(text)) return { kind: "enum", value: text };
  return null;
}

function claim(file, name, raw, at, extra = {}) {
  const q = quantityOf(name, raw);
  if (!q) return null;
  const { len, ...rest } = extra; extra = rest;
  const line = lineAt(file.text, at);
  const lineStart = file.text.lastIndexOf("\n", at - 1) + 1;
  const lineEnd = file.text.indexOf("\n", at);
  const sentence = file.text.slice(lineStart, lineEnd < 0 ? file.text.length : lineEnd).replace(/^\s*(?:\*|#|\/\/)\s?/, "").trim();
  const base = {
    id: `${file.path}:${at}`, path: file.path, line, start: lineStart, end: lineEnd < 0 ? file.text.length : lineEnd, sentence, masked: sentence.toLowerCase(),
    cls: "comment", weight: WEIGHTS.comment, mentionsDefault: true, toks: [], ticks: [], explicitKey: name, rel: "=", raw: String(raw), numStart: at, numEnd: at + (len ?? String(raw).length),
    documentedDefault: file.path.endsWith(".py") ? "function" : "type", ...extra,
  };
  if (q.kind === "enum") return { ...base, kind: "enum", value: q.value };
  const kind = q.kindOverride || q.kind;
  return { ...base, kind, lo: q.lo, hi: q.hi, claimLo: q.lo, claimHi: q.hi, unit: q.unit, value: q.value, ...(q.scales ? { scales: q.scales } : {}) };
}

/** Claims: defaults stated in doc comments, keyed by the option they describe. */
export function documentedDefaults(file, lang) {
  const out = [];
  const t = file.text;
  const push = (c) => { if (c) out.push(c); };
  if (lang === "js" || lang === "java" || lang === "kt" || lang === "cs" || lang === "php" || lang === "swift" || lang === "rs" || lang === "go") {
    // /** … @default 10000 … */ followed by the property it documents
    for (const m of t.matchAll(/\/\*\*((?:(?!\*\/)[\s\S]){0,1500}?)\*\/\s*(?:(?:readonly|public|private|protected|static|export|declare)\s+)*["']?([A-Za-z_$][\w$]*)["']?\??\s*[:=(]/g)) {
      const d = new RegExp(String.raw`@default(?:Value)?\s+` + VALUE).exec(m[1]);
      if (d) push(claim(file, m[2], d[1], m.index + 3 + d.index + d[0].lastIndexOf(d[1])));
    }
    // @param {number} [options.timeout=3000]
    for (const m of t.matchAll(/@param\s+(?:\{[^}\n]*\}\s*)?\[([A-Za-z_$][\w$.]*)\s*=\s*([^\]]+?)\s*\]/g)) {
      const name = m[1].split(".").pop();
      push(claim(file, name, m[2].replace(/^["'`]|["'`]$/g, ""), m.index + m[0].lastIndexOf(m[2]), { documentedDefault: "function" })); // a @param belongs to its function
    }
  }
  if (lang === "py") {
    // :param timeout: Seconds to wait (default: 30).   timeout (int): Seconds. Defaults to 30.   timeout : int, default 30
    const styles = [
      /:param\s+(?:[\w\[\], .|]+\s+)?([a-z_]\w*):((?:(?!\n\s*:|\n\s*\n|""")[\s\S]){0,400})/g,
      /^\s+([a-z_]\w*)\s*\([^)\n]{1,40}\)\s*:((?:(?!\n\s+[a-z_]\w*\s*\(|\n\s*\n|""")[\s\S]){0,400})/gm,
      /^\s+([a-z_]\w*)\s+:\s+([^\n]{0,120})/gm,
    ];
    for (const re of styles) for (const m of t.matchAll(re)) {
      const d = new RegExp(String.raw`(?<![-\w])(?:defaults?\s+(?:to|is)|default(?:s)?\s*[:=]|default)\s+` + VALUE + String.raw`(?=\s*[).,;\n]|$)`, "i").exec(m[2]);
      if (d) push(claim(file, m[1], d[1], m.index + m[0].length - m[2].length + d.index + d[0].lastIndexOf(d[1])));
    }
  }
  return out;
}

function fact(file, name, raw, at, extra = {}) {
  const q = quantityOf(name, raw);
  if (!q) return null;
  const kt = keyTokens(name);
  const base = { key: name, tokens: kt.tokens, role: kt.role, raw: String(raw), path: file.path, line: lineAt(file.text, at), start: at, end: at + (extra.len ?? String(raw).length), cls: extra.cls || "code", weight: weightOf(extra.cls || "code"), isDefault: true, public: true, declaredDefault: true };
  if (q.kind === "enum") return { ...base, kind: "enum", value: q.value };
  return { ...base, kind: q.kindOverride || q.kind, lo: q.lo, hi: q.hi, unit: q.unit, ...(q.scales ? { scales: q.scales } : {}) };
}

/** Facts: defaults the code itself declares. */
export function declaredDefaults(file, lang) {
  const out = [];
  const t = file.text;
  const push = (f) => { if (f) out.push(f); };
  if (lang === "js") {
    // const DEFAULTS = { retries: 3, timeout: 30000 };   export const defaultOptions = Object.freeze({ … });
    for (const m of t.matchAll(/\b(?:const|let|var)\s+(\w*(?:default|option|config|setting|preset)\w*)\s*(?::[^=\n]+)?=\s*(?:Object\.freeze\()?\{([^{}\n]*)\}/gi)) {
      const bodyAt = m.index + m[0].lastIndexOf(m[2]);
      for (const p of m[2].matchAll(/["']?([A-Za-z_$][\w$]*)["']?\s*:\s*([-+]?\d[\d_]*(?:\.\d+)?(?:[eE][-+]?\d+)?(?:\s*\*\*?\s*\d[\d_]*(?:\.\d+)?)*(?=\s*(?:,|$))|["'][^"'\n]{1,40}["'])/g)) {
        const quoted = /^["']/.test(p[2]);
        const raw = quoted ? p[2].slice(1, -1) : p[2]; // a quoted "*.json" is text; an unquoted 30 * 1000 is a product (quantityOf evaluates it)
        push(fact(file, p[1], raw, bodyAt + p.index + p[0].lastIndexOf(p[2]) + (quoted ? 1 : 0), { len: raw.length }));
      }
    }
  }
  if (lang === "go") {
    // Timeout time.Duration `yaml:"timeout" default:"30s" env:"TIMEOUT" envDefault:"30s"`
    for (const m of t.matchAll(/^\s*([A-Z]\w*)\s+[\w.*\[\]]+\s+`([^`\n]*)`/gm)) {
      const tag = m[2];
      const d = /\b(?:default|envDefault)\s*:\s*"([^"]+)"/.exec(tag);
      if (!d) continue;
      const named = /\b(?:yaml|json|mapstructure|toml)\s*:\s*"([\w.-]+)/.exec(tag);
      const name = named && named[1] !== "-" ? named[1] : m[1];
      push(fact(file, name, d[1], m.index + m[0].indexOf(tag) + d.index + d[0].lastIndexOf(d[1])));
    }
  }
  if (lang === "py") {
    // timeout: int = Field(default=30, …) / Field(30, …) / field(default=30)
    for (const m of t.matchAll(/^\s+([a-z_]\w*)\s*(?::\s*[^=\n]+)?=\s*(?:Field|field|attr\.ib|attrs\.field)\(\s*(?:default\s*=\s*)?([-+]?\d[\d_]*(?:\.\d+)?(?:[eE][-+]?\d+)?(?:\s*\*\*?\s*\d[\d_]*(?:\.\d+)?)*(?=\s*[,)])|["'][^"'\n]{1,40}["'])/gm)) {
      const q = /^["']/.test(m[2]), raw = q ? m[2].slice(1, -1) : m[2];
      push(fact(file, m[1], raw, m.index + m[0].lastIndexOf(m[2]) + (q ? 1 : 0), { len: raw.length }));
    }
    // add_argument("--timeout", type=int,\n    default=30, …)
    for (const m of t.matchAll(/add_argument\(\s*(?:["']-\w["']\s*,\s*)?["']--([\w-]+)["']([^()]|\([^()]*\)){0,400}?\bdefault\s*=\s*([-+]?\d[\d_]*(?:\.\d+)?(?:[eE][-+]?\d+)?(?:\s*\*\*?\s*\d[\d_]*(?:\.\d+)?)*(?=\s*[,)])|["'][^"'\n]{1,40}["'])/g)) {
      if (!/\n/.test(m[0])) continue; // one-line calls are read with the other option fallbacks
      const q = /^["']/.test(m[3]), raw = q ? m[3].slice(1, -1) : m[3];
      push(fact(file, m[1].replace(/-/g, "_"), raw, m.index + m[0].lastIndexOf(m[3]) + (q ? 1 : 0), { len: raw.length }));
    }
  }
  return out;
}

/** JSON Schema / OpenAPI: {"properties": {"timeout": {"type": "integer", "default": 30}}}. entries come from the config parsers. */
export function schemaDefaults(entries, file) {
  const out = [];
  for (const e of entries) {
    const p = e.path;
    if (p.length < 3 || p[p.length - 1] !== "default" || p[p.length - 3] !== "properties") continue;
    if (e.type === "null" || e.type === "bool") continue;
    const names = p.filter((x, i) => p[i - 1] === "properties");
    const f = fact({ path: file.path, text: file.text }, names.join("."), e.raw, e.start, { cls: "config" });
    if (f) out.push(f);
  }
  return out;
}
