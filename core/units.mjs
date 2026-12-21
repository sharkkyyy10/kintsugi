// Quantities, units and versions. Pure: no I/O, runs in Node, browsers and Workers.
//
// Every quantity is stored in the base unit of its kind:
//   time → seconds, length → metres, mass → kilograms, data → bytes,
//   rate → per second, datarate → bytes per second, number → 1,
//   temperature → kelvin, version → major*1e6 + minor*1e3 + patch.
// A unit may be ambiguous (MB is 10^6 or 2^20 bytes); it then carries
// two factors and a value becomes an interval covering both readings.

const U = (kind, factor, style, alt) => ({ kind, factor, style, alt });

/** alias → unit. Case-sensitive entries first, then lowercase fallbacks. */
const EXACT = {
  // data (case matters: MB bytes, Mb bits)
  B: U("data", 1, "abbr"), KB: U("data", 1e3, "abbr", 1024), kB: U("data", 1e3, "abbr", 1024),
  MB: U("data", 1e6, "abbr", 1048576), GB: U("data", 1e9, "abbr", 1073741824),
  TB: U("data", 1e12, "abbr", 1099511627776),
  KiB: U("data", 1024, "abbr"), MiB: U("data", 1048576, "abbr"), GiB: U("data", 1073741824, "abbr"),
  TiB: U("data", 1099511627776, "abbr"),
  Ki: U("data", 1024, "abbr"), Mi: U("data", 1048576, "abbr"), Gi: U("data", 1073741824, "abbr"),
  Ti: U("data", 1099511627776, "abbr"),
  Kb: U("data", 125, "abbr"), Mb: U("data", 125000, "abbr"), Gb: U("data", 125000000, "abbr"),
  K: U("data", 1024, "abbr", 1e3), M: U("data", 1048576, "abbr", 1e6), G: U("data", 1073741824, "abbr", 1e9),
  // time
  ns: U("time", 1e-9, "abbr"), us: U("time", 1e-6, "abbr"), "µs": U("time", 1e-6, "abbr"), "μs": U("time", 1e-6, "abbr"),
  ms: U("time", 1e-3, "abbr"), s: U("time", 1, "abbr"), m: U("time", 60, "abbr"), h: U("time", 3600, "abbr"),
  d: U("time", 86400, "abbr"), w: U("time", 604800, "abbr"),
  // length
  nm: U("length", 1e-9, "abbr"), mm: U("length", 1e-3, "abbr"), cm: U("length", 1e-2, "abbr"), km: U("length", 1e3, "abbr"),
  // rate and frequency
  Hz: U("rate", 1, "abbr"), kHz: U("rate", 1e3, "abbr"), MHz: U("rate", 1e6, "abbr"), GHz: U("rate", 1e9, "abbr"),
  // misc
  "%": U("number", 0.01, "abbr"),
  "°C": U("temperature", 1, "abbr"), "ºC": U("temperature", 1, "abbr"), "°F": U("temperature", 1, "abbr"),
};

const LOWER = {
  // time
  nanosecond: U("time", 1e-9, "word"), microsecond: U("time", 1e-6, "word"), millisecond: U("time", 1e-3, "word"),
  msec: U("time", 1e-3, "abbr"), millis: U("time", 1e-3, "abbr"),
  second: U("time", 1, "word"), sec: U("time", 1, "abbr"), secs: U("time", 1, "abbr"),
  minute: U("time", 60, "word"), min: U("time", 60, "abbr"), mins: U("time", 60, "abbr"),
  hour: U("time", 3600, "word"), hr: U("time", 3600, "abbr"), hrs: U("time", 3600, "abbr"),
  day: U("time", 86400, "word"), week: U("time", 604800, "word"), wk: U("time", 604800, "abbr"),
  month: U("time", 2629800, "word"), year: U("time", 31557600, "word"), yr: U("time", 31557600, "abbr"),
  // length
  metre: U("length", 1, "word"), meter: U("length", 1, "word"), kilometre: U("length", 1e3, "word"),
  kilometer: U("length", 1e3, "word"), centimetre: U("length", 1e-2, "word"), centimeter: U("length", 1e-2, "word"),
  millimetre: U("length", 1e-3, "word"), millimeter: U("length", 1e-3, "word"),
  inch: U("length", 0.0254, "word"), foot: U("length", 0.3048, "word"), feet: U("length", 0.3048, "word"),
  mile: U("length", 1609.344, "word"),
  // mass
  mg: U("mass", 1e-6, "abbr"), g: U("mass", 1e-3, "abbr"), kg: U("mass", 1, "abbr"),
  gram: U("mass", 1e-3, "word"), kilogram: U("mass", 1, "word"), milligram: U("mass", 1e-6, "word"),
  // data (lowercase prose spellings are taken as bytes, binary-or-decimal)
  byte: U("data", 1, "word"), bytes: U("data", 1, "word"),
  kb: U("data", 1e3, "abbr", 1024), mb: U("data", 1e6, "abbr", 1048576), gb: U("data", 1e9, "abbr", 1073741824),
  tb: U("data", 1e12, "abbr", 1099511627776), kib: U("data", 1024, "abbr"), mib: U("data", 1048576, "abbr"),
  gib: U("data", 1073741824, "abbr"),
  kilobyte: U("data", 1e3, "word", 1024), megabyte: U("data", 1e6, "word", 1048576),
  gigabyte: U("data", 1e9, "word", 1073741824), terabyte: U("data", 1e12, "word", 1099511627776),
  kibibyte: U("data", 1024, "word"), mebibyte: U("data", 1048576, "word"), gibibyte: U("data", 1073741824, "word"),
  bit: U("data", 0.125, "word"), kilobit: U("data", 125, "word"), megabit: U("data", 125000, "word"),
  // datarate
  "b/s": U("datarate", 1, "abbr"), "kb/s": U("datarate", 1e3, "abbr", 1024), "mb/s": U("datarate", 1e6, "abbr", 1048576),
  "gb/s": U("datarate", 1e9, "abbr", 1073741824), kbps: U("datarate", 125, "abbr"), mbps: U("datarate", 125000, "abbr"),
  gbps: U("datarate", 125000000, "abbr"),
  // rate
  hertz: U("rate", 1, "word"), rps: U("rate", 1, "abbr"), qps: U("rate", 1, "abbr"),
  "/s": U("rate", 1, "abbr"), "/sec": U("rate", 1, "abbr"), "/min": U("rate", 1 / 60, "abbr"), "/h": U("rate", 1 / 3600, "abbr"),
  "per second": U("rate", 1, "word"), "per minute": U("rate", 1 / 60, "word"), "per hour": U("rate", 1 / 3600, "word"),
  "req/s": U("rate", 1, "abbr"), "requests per second": U("rate", 1, "word"),
  // number
  percent: U("number", 0.01, "word"), "per cent": U("number", 0.01, "word"),
  // temperature
  celsius: U("temperature", 1, "word"), fahrenheit: U("temperature", 1, "word"), kelvin: U("temperature", 1, "word"),
  degc: U("temperature", 1, "abbr"), degf: U("temperature", 1, "abbr"),
};

/** Units that are only accepted glued to a number in compact config style ("15m", "2h", "512M"). */
const COMPACT_ONLY = new Set(["m", "h", "d", "w", "s", "K", "M", "G", "B", "g"]);

/** Preferred display units per kind, largest first, with word and abbreviation forms. */
export const FAMILY = {
  time: [["year", "y", 31557600], ["week", "w", 604800], ["day", "d", 86400], ["hour", "h", 3600],
    ["minute", "min", 60], ["second", "s", 1], ["millisecond", "ms", 1e-3], ["microsecond", "µs", 1e-6]],
  data: [["terabyte", "TB", 1e12], ["gigabyte", "GB", 1e9], ["megabyte", "MB", 1e6], ["kilobyte", "KB", 1e3], ["byte", "B", 1]],
  length: [["kilometre", "km", 1e3], ["metre", "m", 1], ["centimetre", "cm", 1e-2], ["millimetre", "mm", 1e-3]],
  mass: [["kilogram", "kg", 1], ["gram", "g", 1e-3], ["milligram", "mg", 1e-6]],
  rate: [["per second", "/s", 1], ["per minute", "/min", 1 / 60]],
  datarate: [["gigabyte per second", "GB/s", 1e9], ["megabyte per second", "MB/s", 1e6], ["kilobyte per second", "KB/s", 1e3]],
};

function singular(w) {
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

/**
 * Look up a unit alias. `compact` allows single-letter config units glued to a number.
 * Returns {kind, factor, alt?, style, alias} or null.
 */
const SPACED_OK = new Set(["s", "h"]);

export function lookupUnit(alias, { compact = false, spaced = false } = {}) {
  if (!alias) return null;
  const a = alias.trim();
  if (spaced && SPACED_OK.has(a)) return { ...EXACT[a], alias: a };
  if (EXACT[a] && (compact || !COMPACT_ONLY.has(a))) return { ...EXACT[a], alias: a };
  const l = a.toLowerCase();
  if (LOWER[l] && (compact || !COMPACT_ONLY.has(l))) return { ...LOWER[l], alias: a };
  const s = singular(l);
  if (LOWER[s] && LOWER[s].style === "word") return { ...LOWER[s], alias: a };
  if (compact && EXACT[a]) return { ...EXACT[a], alias: a };
  return null;
}

/** Convert a temperature reading to kelvin. */
function toKelvin(v, alias) {
  const a = alias.toLowerCase();
  if (a.includes("f")) return (v - 32) * 5 / 9 + 273.15;
  if (a.includes("c")) return v + 273.15;
  return v;
}

/** Parse a number written with separators, decimals or an exponent. Returns {value, decimals} or null. */
export function parseNumber(text) {
  const t = String(text).trim().replace(/[_,](?=\d{3}\b)/g, "").replace(/_/g, "");
  if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) return null;
  const value = Number(t);
  if (!Number.isFinite(value)) return null;
  const dot = t.replace(/[eE].*$/, "").split(".")[1];
  const exp = /[eE]([-+]?\d+)/.exec(t);
  return { value, decimals: dot ? dot.length : 0, exponent: exp ? Number(exp[1]) : 0 };
}

/**
 * Turn (number, unit) into an interval in base units.
 * Rounding: a value written with d decimals is taken as ±half a unit in the last place.
 */
export function toInterval(num, unit, { hedge = false } = {}) {
  let lo, hi;
  const half = num.decimals > 0 ? 0.5 * 10 ** (-num.decimals + num.exponent) : 0;
  if (unit && unit.kind === "temperature") {
    const k = toKelvin(num.value, unit.alias || "");
    lo = k - half; hi = k + half;
  } else {
    const f1 = unit ? unit.factor : 1;
    const f2 = unit && unit.alt ? unit.alt : f1;
    const a = (num.value - half) * Math.min(f1, f2);
    const b = (num.value + half) * Math.max(f1, f2);
    lo = Math.min(a, b); hi = Math.max(a, b);
  }
  if (unit && unit.kind === "time" && unit.factor === 31557600) { // a year is 365 to 366 days
    const d365 = num.value * 31536000, d366 = num.value * 31622400;
    lo = Math.min(lo, d365, d366); hi = Math.max(hi, d365, d366);
  }
  if (hedge) { const w = Math.abs(num.value * (unit ? unit.factor : 1)) * 0.1; lo -= w; hi += w; }
  return { lo, hi };
}

const NUM = String.raw`[-+]?(?:\d{1,3}(?:[,_]\d{3})+|\d+)(?:\.\d+)?(?:[eE][-+]?\d+)?|[-+]?\.\d+`;

/**
 * Parse a compact quantity string such as "15m", "1h30m", "900s", "512Mi", "1.5 GB", "30 seconds", "10%".
 * Returns {kind, lo, hi, value, unit} or null. Plain numbers return kind "number".
 */
export function parseQuantity(text, { hint } = {}) {
  const t = String(text).trim();
  if (!t || t.length > 40) return null;
  // Go-style multi-part durations: 1h30m, 2m30s, 1h, 500ms
  const go = /^(\d+(?:\.\d+)?(?:ns|us|µs|ms|s|m|h))+$/.test(t);
  if (go && hint !== "length" && hint !== "data") {
    let total = 0;
    for (const m of t.matchAll(/(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/g)) total += Number(m[1]) * EXACT[m[2]].factor;
    return { kind: "time", lo: total, hi: total, value: total, unit: { kind: "time", factor: 1, alias: "s", style: "abbr" } };
  }
  const m = new RegExp(`^(${NUM})\\s*([A-Za-zµμ°º%/][A-Za-zµμ°º%/ ]*)?$`).exec(t);
  if (!m) return null;
  const num = parseNumber(m[1]);
  if (!num) return null;
  const alias = (m[2] || "").trim();
  if (!alias) return { kind: "number", lo: num.value, hi: num.value, value: num.value, unit: null, num };
  let unit = lookupUnit(alias, { compact: true });
  if (alias === "m" && hint === "length") unit = { kind: "length", factor: 1, alias: "m", style: "abbr" };
  if (["M", "K", "G"].includes(alias) && hint && hint !== "data") return null;
  if (!unit) return null;
  if (unit.kind === "time" && alias === "m" && hint === "data") return null;
  const iv = toInterval({ ...num, decimals: 0 }, unit);
  return { kind: unit.kind, lo: iv.lo, hi: iv.hi, value: num.value * unit.factor, unit, num };
}

/** Pick a unit alias for display that keeps the reader's style and yields a tidy number. */
export function formatQuantity(base, kind, prefer) {
  if (kind === "number") {
    if (prefer && prefer.alias && /%|percent/.test(prefer.alias)) return `${tidy(base * 100)}${prefer.alias === "%" ? "%" : " " + prefer.alias}`;
    return tidy(base);
  }
  if (kind === "version") return formatVersion(base);
  if (kind === "temperature") return `${tidy(base - 273.15)} °C`;
  const fam = FAMILY[kind];
  const word = prefer ? prefer.style === "word" : false;
  if (prefer && prefer.factor) {
    const v = base / prefer.factor;
    if (isTidy(v) && (Math.abs(v) < 1000 || !fam)) return render(v, prefer.alias, word);
  }
  if (fam) {
    for (const [w, a, f] of fam) {
      const v = base / f;
      if (Math.abs(v) >= 1 && isTidy(v)) return word ? render(v, w, true) : render(v, a, false);
    }
    const last = fam[fam.length - 1];
    return word ? render(base / last[2], last[0], true) : render(base / last[2], last[1], false);
  }
  return tidy(base);
}

function render(v, alias, word) {
  if (!word) return `${tidy(v)}${/^[%]$/.test(alias) ? "" : " "}${alias}`;
  const plural = Math.abs(v) === 1 ? alias.replace(/s$/, "") : alias.endsWith("s") ? alias : alias + "s";
  return `${tidy(v)} ${plural}`;
}
function isTidy(v) { return Math.abs(v * 100 - Math.round(v * 100)) < 1e-6 * Math.max(1, Math.abs(v * 100)); }
export function tidy(v) {
  if (Number.isInteger(v)) return String(v);
  const r = Math.round(v * 100) / 100;
  return String(r);
}

// ---------------------------------------------------------------- versions

export const VERSION_INF = 1e12;
export function encodeVersion(major, minor = 0, patch = 0) { return major * 1e6 + minor * 1e3 + patch; }
export function formatVersion(code) {
  if (code >= VERSION_INF) return "∞";
  const major = Math.floor(code / 1e6), minor = Math.floor((code % 1e6) / 1e3), patch = Math.round(code % 1e3);
  return patch ? `${major}.${minor}.${patch}` : minor ? `${major}.${minor}` : `${major}`;
}

/** "18" → [18.0.0, 18.999.999]; "18.17" → [18.17.0, 18.17.999]; "18.17.1" → exact. */
export function versionSpan(text) {
  const m = /^v?(\d{1,4})(?:\.(\d{1,3}|x|\*))?(?:\.(\d{1,3}|x|\*))?$/.exec(String(text).trim());
  if (!m) return null;
  const major = Number(m[1]);
  if (m[2] === undefined || m[2] === "x" || m[2] === "*") return { lo: encodeVersion(major), hi: encodeVersion(major, 999, 999) };
  const minor = Number(m[2]);
  if (m[3] === undefined || m[3] === "x" || m[3] === "*") return { lo: encodeVersion(major, minor), hi: encodeVersion(major, minor, 999) };
  const v = encodeVersion(major, minor, Number(m[3]));
  return { lo: v, hi: v };
}

/**
 * The minimum version a range admits, as a span (so "^20" → [20.0.0, 20.0.0] exactly,
 * ">=18" → 18.0.0, "18 || 20" → 18). Returns null if the range has no lower bound.
 */
export function lowestVersion(range) {
  const t = String(range).trim().replace(/(>=|<=|>|<|~|\^|=)\s+(?=\d)/g, "$1").replace(/,/g, " "); // ">= 3.11, < 4.0"
  if (!t || /^(lts|latest|\*|node|current)/i.test(t)) return null;
  const alts = t.split("||").map((s) => s.trim()).filter(Boolean);
  let best = null;
  for (const alt of alts) {
    let lo = null;
    for (const part of alt.split(/\s+/)) {
      const m = /^(>=|>|\^|~|=|v)?\s*(\d{1,4}(?:\.(?:\d{1,3}|x|\*)){0,2})$/.exec(part);
      if (!m) continue;
      const span = versionSpan(m[2]);
      if (!span) continue;
      if (m[1] === ">") lo = span.hi + 1;
      else if (m[1] === "<" || m[1] === "<=") continue;
      else lo = span.lo;
    }
    if (lo !== null && (best === null || lo < best)) best = lo;
  }
  return best === null ? null : best;
}
