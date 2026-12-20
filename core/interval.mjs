// Documented arithmetic rules, decided exactly. Pure.
//
//   "`read_timeout` × `max_retries` must be less than `request_deadline`."
//
// Each name is a quantity whose current value is an interval (a point, a documented range, or
// the two readings of an ambiguous unit). The rule holds when it holds for every value in those
// intervals, is broken when it fails for every value, and is at risk when only some values break it.
//
// Interval arithmetic gives an enclosure of an expression's range. Moore's fundamental theorem:
// if every variable occurs at most once, the enclosure is the exact range. Otherwise it may be
// too wide (the dependency problem: x − x over [0, 1] gives [−1, 1], not 0). Bisecting the
// widest repeated variable shrinks the excess linearly with width (Moore's refinement), so
// branch-and-bound either decides the rule or reports that the given depth was not enough.
//
// Before any number is compared, the rule must type-check: quantities form an abelian group
// under × and ÷ over the dimensions (time, length, mass, data, temperature), and + − < only join
// equal dimensions (Kennedy, "Dimension types", 1994). "timeout + retries < deadline" is
// rejected as a dimension error rather than compared.

const DIMS = {
  time: { T: 1 }, length: { L: 1 }, mass: { M: 1 }, data: { D: 1 }, temperature: { K: 1 },
  rate: { T: -1 }, datarate: { D: 1, T: -1 }, number: {}, count: {}, percent: {},
};

export function dimOf(kind) { return DIMS[kind] || null; }

const dimMul = (a, b, sign = 1) => {
  const o = { ...a };
  for (const [k, v] of Object.entries(b)) { o[k] = (o[k] || 0) + sign * v; if (!o[k]) delete o[k]; }
  return o;
};
const dimEq = (a, b) => { const ka = Object.keys(a), kb = Object.keys(b); return ka.length === kb.length && ka.every((k) => a[k] === b[k]); };
export function dimText(d) {
  const parts = Object.entries(d).map(([k, v]) => ({ T: "time", L: "length", M: "mass", D: "data", K: "temperature" }[k] + (v === 1 ? "" : `^${v}`)));
  return parts.length ? parts.join("·") : "a plain number";
}

// ------------------------------------------------------------ parsing

const WORD_OPS = [[/\bmultiplied by\b/gi, "*"], [/\bdivided by\b/gi, "/"], [/\btimes\b/gi, "*"], [/\bplus\b/gi, "+"], [/\bminus\b/gi, "-"], [/\bover\b/gi, "/"]];

/** Parse "a * (b + 2)" into an AST. Names are identifiers. Returns null if it is not a whole expression. */
export function parseExpr(src) {
  let s = String(src);
  for (const [re, op] of WORD_OPS) s = s.replace(re, ` ${op} `);
  s = s.replace(/[×·]/g, "*").replace(/÷/g, "/").replace(/−/g, "-");
  const toks = [];
  const re = /\s*(?:(\d+(?:\.\d+)?(?:e[+-]?\d+)?)|([A-Za-z_][\w.]*)|([-+*/()]))/gy;
  let m, at = 0;
  while (at < s.length) {
    re.lastIndex = at;
    m = re.exec(s);
    if (!m) { if (/^\s*$/.test(s.slice(at))) break; return null; }
    at = re.lastIndex;
    toks.push(m[1] ? { t: "num", v: Number(m[1]) } : m[2] ? { t: "var", v: m[2] } : { t: m[3] });
  }
  let i = 0;
  const peek = () => toks[i] && toks[i].t;
  function primary() {
    const k = toks[i++];
    if (!k) throw 0;
    if (k.t === "num") return { op: "num", v: k.v };
    if (k.t === "var") return { op: "var", name: k.v };
    if (k.t === "(") { const e = sum(); if (peek() !== ")") throw 0; i++; return e; }
    if (k.t === "-") return { op: "neg", a: primary() };
    throw 0;
  }
  function product() { let a = primary(); while (peek() === "*" || peek() === "/") { const op = toks[i++].t; a = { op, a, b: primary() }; } return a; }
  function sum() { let a = product(); while (peek() === "+" || peek() === "-") { const op = toks[i++].t; a = { op, a, b: product() }; } return a; }
  try { const e = sum(); return i === toks.length ? e : null; } catch { return null; }
}

export function variables(ast, out = []) {
  if (!ast) return out;
  if (ast.op === "var") out.push(ast.name);
  if (ast.a) variables(ast.a, out);
  if (ast.b) variables(ast.b, out);
  return out;
}

export function hasOperator(ast) { return !!ast && ast.op !== "var" && ast.op !== "num"; }

// ------------------------------------------------------------ dimensions

/** Infer the dimension of an expression, or throw a readable error. env: name → {kind}. */
export function dimension(ast, env) {
  switch (ast.op) {
    case "num": return {};
    case "var": { const d = dimOf(env[ast.name] && env[ast.name].kind); if (!d) throw new Error(`unknown unit for ${ast.name}`); return d; }
    case "neg": return dimension(ast.a, env);
    case "*": return dimMul(dimension(ast.a, env), dimension(ast.b, env));
    case "/": return dimMul(dimension(ast.a, env), dimension(ast.b, env), -1);
    default: {
      const a = dimension(ast.a, env), b = dimension(ast.b, env);
      if (!dimEq(a, b)) throw new Error(`adds ${dimText(a)} to ${dimText(b)}`);
      return a;
    }
  }
}

// ------------------------------------------------------------ interval arithmetic

const I = (lo, hi) => ({ lo, hi });
const mulI = (x, y) => { const p = [x.lo * y.lo, x.lo * y.hi, x.hi * y.lo, x.hi * y.hi].map((v) => (Number.isNaN(v) ? 0 : v)); return I(Math.min(...p), Math.max(...p)); };
const divI = (x, y) => (y.lo <= 0 && y.hi >= 0 ? I(-Infinity, Infinity) : mulI(x, I(1 / y.hi, 1 / y.lo)));

/** Enclosure of the expression's range over the box env: name → {lo, hi}. */
export function evalInterval(ast, env) {
  switch (ast.op) {
    case "num": return I(ast.v, ast.v);
    case "var": { const v = env[ast.name]; return I(v.lo, v.hi); }
    case "neg": { const a = evalInterval(ast.a, env); return I(-a.hi, -a.lo); }
    case "+": { const a = evalInterval(ast.a, env), b = evalInterval(ast.b, env); return I(a.lo + b.lo, a.hi + b.hi); }
    case "-": { const a = evalInterval(ast.a, env), b = evalInterval(ast.b, env); return I(a.lo - b.hi, a.hi - b.lo); }
    case "*": return mulI(evalInterval(ast.a, env), evalInterval(ast.b, env));
    case "/": return divI(evalInterval(ast.a, env), evalInterval(ast.b, env));
  }
  throw new Error("bad expression");
}

/** Every variable occurs at most once across the given expressions (Moore: the enclosure is exact). */
export function singleUse(...asts) {
  const names = asts.flatMap((a) => variables(a));
  return new Set(names).size === names.length;
}

/**
 * Decide `lhs op rhs` over a box. op ∈ < <= > >=.
 * Returns {verdict: "holds" | "broken" | "at-risk" | "unknown", lhs, rhs, exact, witness?}.
 * "at-risk": some values in the box break the rule and some keep it (proved, not guessed).
 */
export function decideRule(lhs, op, rhs, env, { depth = 18 } = {}) {
  const diff = { op: "-", a: lhs, b: rhs }; // rule ⇔ diff < 0 (or ≤, >, ≥)
  const lt = op === "<" || op === "<=", strict = op === "<" || op === ">";
  const ok = (r) => (lt ? (strict ? r.hi < 0 : r.hi <= 0) : (strict ? r.lo > 0 : r.lo >= 0));
  const bad = (r) => (lt ? (strict ? r.lo >= 0 : r.lo > 0) : (strict ? r.hi <= 0 : r.hi < 0));
  const exact = singleUse(lhs, rhs);
  const L = evalInterval(lhs, env), R = evalInterval(rhs, env);
  let sawOk = false, sawBad = false, witness = null, undecided = false;
  const repeated = (() => { const n = variables(diff); return [...new Set(n.filter((x, i) => n.indexOf(x) !== i))]; })();
  (function search(box, d) {
    const r = evalInterval(diff, box);
    if (ok(r)) { sawOk = true; return; }
    if (bad(r)) { sawBad = true; witness ||= box; return; }
    if (exact || d === 0) {
      if (exact) { sawOk = true; sawBad = true; witness ||= box; } else undecided = true;
      return;
    }
    const pick = (repeated.length ? repeated : Object.keys(box)).filter((k) => Number.isFinite(box[k].lo) && Number.isFinite(box[k].hi) && box[k].hi > box[k].lo)
      .sort((a, b) => (box[b].hi - box[b].lo) - (box[a].hi - box[a].lo))[0];
    if (!pick) { undecided = true; return; }
    const mid = (box[pick].lo + box[pick].hi) / 2;
    search({ ...box, [pick]: I(box[pick].lo, mid) }, d - 1);
    search({ ...box, [pick]: I(mid, box[pick].hi) }, d - 1);
  })(Object.fromEntries(Object.entries(env).map(([k, v]) => [k, I(v.lo, v.hi)])), depth);
  const verdict = sawBad && !sawOk && !undecided ? "broken" : sawBad ? "at-risk" : undecided ? "unknown" : "holds";
  return { verdict, lhs: L, rhs: R, exact, witness };
}
