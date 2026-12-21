// Tokens, identifiers, synonyms and sentences. Pure.

/** Words that carry no identity in a key name. */
const GENERIC = new Set([
  "default", "config", "cfg", "conf", "setting", "value", "val", "env", "var", "const", "constant",
  "option", "opt", "param", "the", "a", "an", "of", "in", "for", "to", "is", "app", "global", "k",
  "count", "num", "number", "n", "total", "version",
]);

/** Tokens in a key that say how the value is bounded, not what it is. */
export const ROLE = new Set(["max", "min"]);

/** Unit words that may end a key name (SESSION_TTL_SECONDS). value: unit alias. */
export const NAME_UNITS = {
  ms: "ms", millis: "ms", millisecond: "ms", msec: "ms",
  s: "s", sec: "s", secs: "s", second: "s",
  minute: "min", mins: "min",
  hour: "hour", hr: "hour", hrs: "hour", day: "day", week: "week",
  byte: "B", b: "B", kb: "KB", mb: "MB", gb: "GB", kib: "KiB", mib: "MiB", gib: "GiB",
  pct: "%", percent: "%",
};

/** Canonical form for synonyms. Applied after singularising. */
const CANON = {
  lifetime: "ttl", expiry: "ttl", expiration: "ttl", expire: "ttl", expir: "ttl", lifespan: "ttl", last: "ttl",
  "time-to-live": "ttl",
  timeout: "timeout", "time-out": "timeout",
  retry: "retry", retrie: "retry", retried: "retry", attempt: "retry", retrying: "retry",
  maximum: "max", maximal: "max", limit: "max", cap: "max", capped: "max",
  minimum: "min",
  interval: "interval", every: "interval", period: "interval",
  delay: "delay", wait: "delay",
  conn: "connection",
  req: "request",
  thread: "worker",
  concurrent: "concurrency", parallelism: "concurrency",
  mem: "memory",
  pwd: "password", passwd: "password",
  len: "length",
  db: "database",
  auth: "auth", authentication: "auth",
  dir: "directory", folder: "directory",
  img: "image",
  msg: "message",
  num: "count", number: "count",
  sz: "size",
  "node.js": "node", nodejs: "node",
};

const STOP = new Set([
  "the", "a", "an", "and", "or", "of", "to", "in", "on", "at", "by", "for", "with", "is", "are", "was", "be",
  "this", "that", "it", "its", "as", "from", "after", "before", "into", "than", "then", "if", "will", "can",
  "has", "have", "per", "each", "our", "your", "we", "you", "they", "their", "which", "when", "set", "use",
  "used", "using", "also", "only", "all", "any", "not", "no", "default", "defaults", "value", "up", "about",
]);

export function singularize(w) {
  if (w.length <= 3) return w;
  if (/ies$/.test(w) && w.length > 4) return w.slice(0, -3) + "y";
  if (/(ses|xes|ches|shes|zes)$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w) && !/(ss|us|is|ps)$/.test(w)) return w.slice(0, -1);
  return w;
}

export function canon(word) {
  const w = word.toLowerCase();
  if (CANON[w]) return CANON[w];
  const s = singularize(w);
  if (CANON[s]) return CANON[s];
  if (/^expir/.test(s)) return "ttl";
  if (/^retr(y|ie)/.test(s)) return "retry";
  return s;
}

/** Split an identifier (camelCase, snake_case, kebab-case, dotted, digits) into raw lowercase parts. */
export function splitIdentifier(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((p) => p.toLowerCase());
}

/**
 * Analyse a key name. Returns
 *   tokens: canonical content tokens (identity), role: "max"|"min"|null,
 *   unitHint: alias from a unit suffix or null, raw: the parts.
 */
export function keyTokens(name) {
  const parts = splitIdentifier(name);
  const ratio = parts.length >= 2 && parts[parts.length - 2] === "per"; // FILETIMES_PER_MILLISECOND counts; MEM_PER_WORKER_MB is still megabytes
  let unitHint = null;
  let role = null;
  const tokens = [];
  parts.forEach((p, i) => {
    const s = singularize(p);
    if (i === parts.length - 1 && parts.length > 1 && !ratio && NAME_UNITS[s] !== undefined && !(s === "s" && parts.length < 2)) {
      unitHint = NAME_UNITS[s];
      return;
    }
    if (i === parts.length - 1 && parts.length > 1 && p === "min" && /^(timeout|interval|delay|ttl)$/.test(canon(parts[i - 1]))) {
      unitHint = "min";
      return;
    }
    const c = canon(p);
    if (ROLE.has(c)) { role = c; return; }
    if (GENERIC.has(p) || GENERIC.has(c) || /^\d+$/.test(p)) return;
    if (!tokens.includes(c)) tokens.push(c);
  });
  return { tokens, role, unitHint, raw: parts };
}

const NAME_NOISE = new Set(["default", "defaults", "max", "min", "maximum", "minimum", "limit", "maximal", "minimal", "count", "num", "number", "of", "in"]);
/** The words of a name that tell it from its neighbours: no "default", no bound, no unit. */
export function coreName(name) {
  const p = splitIdentifier(name);
  const ratio = p.length >= 2 && p[p.length - 2] === "per"; // requests_per_second and requests_per_minute differ
  return p.filter((w, i) => !NAME_NOISE.has(w) && !(i === p.length - 1 && p.length > 1 && !ratio && NAME_UNITS[singularize(w)] !== undefined)).map(canon);
}
const sameList = (a, b) => a.length > 0 && a.length === b.length && a.every((x, i) => x === b[i]);
const lastPart = (n) => String(n).split(".").pop();
/** Is this the same setting by name? `ingester.max-chunk-age`, `max_chunk_age` and `MaxChunkAge` are; `ParamInHeader` and `Header` are not. */
export function sameName(a, b) {
  const dotted = String(a).includes(".") && String(b).includes("."); // cache.timeout and http.timeout are siblings, not one setting
  return sameList(coreName(a), coreName(b)) || (!dotted && sameList(coreName(lastPart(a)), coreName(lastPart(b))));
}

/** What kind of quantity a key name suggests (used to read unitless numbers). */
const COUNTED = /^(pairs|entries|items|streams|series|labels|backups|requests|retries|attempts|connections|workers|count)$/;
export function kindHint(tokens, raw = []) {
  if (COUNTED.test(raw[raw.length - 1] || "")) return "number"; // bufferPairs counts pairs, whatever a buffer weighs
  const t = new Set(tokens);
  for (const w of ["pool", "batch", "page", "queue", "worker", "connection", "thread", "backlog"]) if (t.has(w) && !t.has("byte") && !t.has("memory")) return "number";
  for (const w of ["ttl", "timeout", "interval", "delay", "duration", "backoff", "age", "window", "deadline", "latency", "grace", "cooldown", "debounce", "throttle", "keepalive", "idle"]) if (t.has(w)) return "time";
  for (const w of ["size", "byte", "memory", "heap", "buffer", "payload", "body", "disk", "storage", "quota"]) if (t.has(w)) return "data";
  for (const w of ["retry", "port", "worker", "replica", "concurrency", "connection", "count", "pool", "thread", "length", "depth", "batch", "page", "item", "shard", "partition", "node", "level"]) if (t.has(w)) return "number";
  return null;
}

/** Tokenise prose into canonical tokens with positions. "time out" becomes "timeout". */
export function tokenize(text) {
  const out = [];
  const re = /[A-Za-z][A-Za-z0-9'.-]*[A-Za-z0-9]|[A-Za-z]/g;
  let m;
  while ((m = re.exec(text))) {
    let raw = m[0].replace(/'s$/, "").replace(/\.$/, "");
    const parts = /[.-]/.test(raw) && !/^node\.js$/i.test(raw) ? raw.split(/[.-]/).filter(Boolean) : [raw];
    let offset = m.index;
    for (const p of parts) {
      out.push({ raw: p, tok: canon(p), start: offset, end: offset + p.length });
      offset += p.length + 1;
    }
  }
  for (let i = 0; i + 1 < out.length; i++) {
    if (/^time[sd]?$/i.test(out[i].raw) && /^out$/i.test(out[i + 1].raw)) {
      out[i] = { ...out[i], tok: "timeout", end: out[i + 1].end };
      out.splice(i + 1, 1);
    }
  }
  return out;
}

/** Canonical content token set for a sentence (identifiers in backticks are split too). */
export function sentenceTokenSet(text) {
  const set = new Set();
  for (const t of tokenize(text)) if (!STOP.has(t.tok)) set.add(t.tok);
  for (const m of text.matchAll(/`([^`]+)`/g)) for (const p of splitIdentifier(m[1])) set.add(canon(p));
  return set;
}

export function isStop(tok) { return STOP.has(tok); }

/**
 * Split prose into sentences with offsets. Keeps abbreviations like "e.g." and decimals intact.
 * Returns [{text, start, end}].
 */
export function sentences(text, base = 0) {
  const out = [];
  let start = 0;
  const n = text.length;
  const push = (s, e) => {
    const raw = text.slice(s, e);
    const lead = raw.length - raw.trimStart().length;
    const t = raw.trim();
    if (t) out.push({ text: t, start: base + s + lead, end: base + s + lead + t.length });
  };
  for (let i = 0; i < n; i++) {
    const c = text[i];
    if (c === "\n" && text[i + 1] === "\n") { push(start, i); start = i + 2; i++; continue; }
    if (c === "\u2029") { push(start, i); start = i + 1; continue; }
    if (c === "." || c === "!" || c === "?") {
      const next = text[i + 1];
      if (next !== undefined && !/\s/.test(next)) continue;
      const before = text.slice(Math.max(0, i - 5), i + 1).toLowerCase();
      if (/(e\.g\.|i\.e\.|etc\.|vs\.|approx\.|cf\.|no\.)$/.test(before)) continue;
      if (/\d$/.test(text[i - 1] || "") && /\d/.test(text[i + 2] || "") && next === " ") { /* "v1. 2" rare */ }
      push(start, i + 1);
      start = i + 1;
    }
  }
  push(start, n);
  return out;
}

/** Mask numbers so a sentence keeps its identity when only its figures change. */
export function maskSentence(text) {
  return text.toLowerCase().replace(/\d+(?:[.,_]\d+)*/g, "#").replace(/\s+/g, " ").trim();
}
