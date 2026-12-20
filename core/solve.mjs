// Decision procedures. Pure, exact where the fragment allows it.
//
// 1. One quantity, many interval claims: the cheapest set of claims to drop so the rest agree
//    is the complement of a maximum-weight stabbed set. Intervals on a line have the Helly
//    property (pairwise intersecting ⇒ a common point), so one sweep finds the exact optimum
//    in O(n log n). The general problem (weighted MaxSAT) is NP-hard; this fragment is not.
// 2. Relations between quantities (a < b, a ≤ b) plus bounds form difference logic. A negative
//    cycle in the constraint graph is exactly an unsatisfiable core. Bellman–Ford finds one.

const EPS = 1e-9;

/** Do two closed intervals (with optional strict ends) overlap, with a relative tolerance? */
export function overlaps(a, b) {
  const tol = EPS * Math.max(1, Math.abs(a.lo === -Infinity ? 0 : a.lo), Math.abs(a.hi === Infinity ? 0 : a.hi), Math.abs(b.lo === -Infinity ? 0 : b.lo), Math.abs(b.hi === Infinity ? 0 : b.hi));
  const lo = Math.max(a.lo, b.lo), hi = Math.min(a.hi, b.hi);
  if (lo < hi - tol) return true;
  if (Math.abs(lo - hi) <= tol) {
    const strict = (a.lo === lo && a.strictLo) || (b.lo === lo && b.strictLo) || (a.hi === hi && a.strictHi) || (b.hi === hi && b.strictHi);
    return !strict;
  }
  return false;
}

/**
 * Maximum-weight stabbing point.
 * items: [{lo, hi, weight, strictLo?, strictHi?}] → {weight, lo, hi, members:Set(index)}
 * Returns the best region [lo, hi] (a point or a segment) and which intervals contain it.
 */
export function maxStab(items) {
  if (!items.length) return { weight: 0, lo: -Infinity, hi: Infinity, members: new Set() };
  const ev = [];
  items.forEach((it, i) => {
    const tolLo = it.strictLo ? Math.abs(it.lo) * EPS + EPS : 0;
    const tolHi = it.strictHi ? Math.abs(it.hi) * EPS + EPS : 0;
    ev.push({ x: it.lo + tolLo, t: 0, i }, { x: it.hi - tolHi, t: 1, i });
  });
  ev.sort((a, b) => (a.x - b.x) || (a.t - b.t));
  let cur = 0, best = -1, bestLo = 0, bestHi = 0;
  const active = new Set();
  let bestMembers = new Set();
  for (let k = 0; k < ev.length; k++) {
    const e = ev[k];
    if (e.t === 0) {
      active.add(e.i);
      cur += items[e.i].weight;
      const next = ev.slice(k + 1).find((x) => x.t === 1 || x.x > e.x);
      if (cur > best + EPS) {
        best = cur;
        bestLo = e.x;
        bestHi = next ? next.x : e.x;
        bestMembers = new Set(active);
      }
    } else {
      active.delete(e.i);
      cur -= items[e.i].weight;
    }
  }
  // tighten the best region to the intersection of its members
  let lo = -Infinity, hi = Infinity;
  for (const i of bestMembers) { lo = Math.max(lo, items[i].lo); hi = Math.min(hi, items[i].hi); }
  if (lo > hi) { lo = bestLo; hi = bestHi; }
  return { weight: best, lo, hi, members: bestMembers };
}

/** Best stabbing weight restricted to points inside `within`. */
export function maxStabWithin(items, within) {
  const clipped = [];
  for (const it of items) {
    if (!overlaps(it, within)) continue;
    clipped.push({ ...it, lo: Math.max(it.lo, within.lo), hi: Math.min(it.hi, within.hi) });
  }
  return maxStab(clipped);
}

/**
 * Exact minimum-weight correction set for one quantity.
 * Returns {region, keep:Set, drop:Set, confidence, contested}.
 * confidence = 1 − (best alternative that keeps a dropped claim) / (best weight).
 */
export function culprits(items, { contestRatio = 1.5 } = {}) {
  const best = maxStab(items);
  const drop = new Set();
  items.forEach((_, i) => { if (!best.members.has(i)) drop.add(i); });
  let alt = 0;
  for (const i of drop) alt = Math.max(alt, maxStabWithin(items, items[i]).weight);
  const confidence = best.weight > 0 ? Math.max(0, 1 - alt / best.weight) : 0;
  return { region: { lo: best.lo, hi: best.hi }, keep: best.members, drop, weight: best.weight, alt, confidence, contested: drop.size > 0 && alt * contestRatio >= best.weight };
}

/** Same idea for categorical values: the heaviest value wins. */
export function enumCulprits(items, { contestRatio = 1.5 } = {}) {
  const byValue = new Map();
  items.forEach((it, i) => {
    const v = String(it.value).toLowerCase();
    if (!byValue.has(v)) byValue.set(v, { weight: 0, members: [] });
    const g = byValue.get(v);
    g.weight += it.weight;
    g.members.push(i);
  });
  const ranked = [...byValue.entries()].sort((a, b) => b[1].weight - a[1].weight);
  const [value, g] = ranked[0];
  const alt = ranked[1] ? ranked[1][1].weight : 0;
  const keep = new Set(g.members);
  const drop = new Set();
  items.forEach((_, i) => { if (!keep.has(i)) drop.add(i); });
  return { value, keep, drop, weight: g.weight, alt, confidence: g.weight ? 1 - alt / g.weight : 0, contested: drop.size > 0 && alt * contestRatio >= g.weight };
}

// ------------------------------------------------------------ difference logic

/** Lexicographic weights (c, k): x − y ≤ c − k·ε. */
function lt(a, b) { const tol = EPS * Math.max(1, Math.abs(a.c), Math.abs(b.c)); return a.c < b.c - tol || (Math.abs(a.c - b.c) <= tol && a.k > b.k); }
function add(a, b) { return { c: a.c + b.c, k: a.k + b.k }; }

/**
 * Find a negative cycle in difference constraints.
 * nodes: string[]; edges: [{from, to, c, strict, src}] meaning to − from ≤ c (strict: < c).
 * Returns null (satisfiable) or the list of edges on a negative cycle (an unsatisfiable core).
 */
export function negativeCycle(nodes, edges) {
  const idx = new Map(nodes.map((n, i) => [n, i]));
  const n = nodes.length;
  const dist = Array.from({ length: n }, () => ({ c: 0, k: 0 }));
  const pred = new Array(n).fill(-1);
  const E = edges.filter((e) => Number.isFinite(e.c)).map((e) => ({ ...e, u: idx.get(e.from), v: idx.get(e.to), w: { c: e.c, k: e.strict ? 1 : 0 } }));
  let last = -1;
  for (let it = 0; it < n; it++) {
    last = -1;
    for (let j = 0; j < E.length; j++) {
      const e = E[j];
      const cand = add(dist[e.u], e.w);
      if (lt(cand, dist[e.v])) { dist[e.v] = cand; pred[e.v] = j; last = e.v; }
    }
    if (last < 0) return null;
  }
  if (last < 0) return null;
  let v = last;
  for (let i = 0; i < n; i++) v = E[pred[v]].u;
  const cycle = [];
  let x = v;
  do {
    const e = E[pred[x]];
    cycle.push(e);
    x = e.u;
  } while (x !== v && cycle.length <= n);
  return cycle.reverse();
}

// ------------------------------------------------------------ exact posterior

/**
 * Exact posterior over the true value of one quantity, given interval claims with log-odds weights.
 *
 * Model: claim i is right with probability p_i, independently, with w_i = log(p_i / (1 − p_i)).
 * For a candidate true value x, log P(evidence | x) = Σ_{i ∋ x} w_i + const. The sum only changes at
 * interval endpoints, so the line splits into finitely many elementary cells (each endpoint, and
 * each open gap between endpoints) plus "every claim is wrong". Cells with the same set of true claims
 * are one hypothesis. With an equal prior per hypothesis, P(h) ∝ exp(S(h)), and the maximum-weight
 * stabbing region is the MAP hypothesis.
 *
 * Returns {cells:[{lo,hi,point,score,p}], pWrong:number[], map}. pWrong[i] = Σ P(cells outside i).
 */
export function posterior(items) {
  const xs = [...new Set(items.flatMap((it) => [it.lo, it.hi]).filter(Number.isFinite))].sort((a, b) => a - b);
  const probes = [];
  if (!xs.length) probes.push({ lo: -Infinity, hi: Infinity, point: false, x: 0 });
  else {
    probes.push({ lo: -Infinity, hi: xs[0], point: false, x: xs[0] - 1 - Math.abs(xs[0]) });
    xs.forEach((x, k) => {
      probes.push({ lo: x, hi: x, point: true, x });
      const nx = xs[k + 1];
      probes.push(nx === undefined
        ? { lo: x, hi: Infinity, point: false, x: x + 1 + Math.abs(x) }
        : { lo: x, hi: nx, point: false, x: (x + nx) / 2 });
    });
  }
  const contains = (it, c) => {
    if (c.point) return overlaps(it, { lo: c.x, hi: c.x });
    return it.lo < c.x && c.x < it.hi;
  };
  // a gap that no claim covers is the same hypothesis as "all wrong": count it once
  const cells = [];
  let none = false;
  for (const c of probes) {
    const members = items.map((it, i) => (contains(it, c) ? i : -1)).filter((i) => i >= 0);
    if (!members.length) { none = true; continue; }
    const key = members.join(",");
    if (cells.some((d) => d.key === key)) continue; // one hypothesis per distinct set of true claims
    cells.push({ lo: c.lo, hi: c.hi, point: c.point, members, key, score: members.reduce((s, i) => s + items[i].weight, 0) });
  }
  if (none || !cells.length) cells.push({ lo: NaN, hi: NaN, point: false, members: [], key: "", score: 0, none: true });
  const top = Math.max(...cells.map((c) => c.score));
  let z = 0;
  for (const c of cells) { c.p = Math.exp(c.score - top); z += c.p; }
  for (const c of cells) c.p /= z;
  const pWrong = items.map((_, i) => cells.reduce((s, c) => s + (c.members.includes(i) ? 0 : c.p), 0));
  const map = cells.reduce((a, b) => (b.score > a.score ? b : a));
  return { cells: cells.map(({ key, ...c }) => c), pWrong, map };
}
