#!/usr/bin/env node
// Kill test for world-speed memory, replayed on real history.
//
// For each repository: remember every quantity's value at moment t0, then ask for it at a later
// moment t1. Between asks, a policy may re-check a limited number of memories against the source
// (the budget). A served memory is stale if its value differs from the truth at t1.
//
// Policies, all with the same re-check budget:
//   world   a memory whose source file was not touched since t0 is certain (a free hash comparison);
//           among touched ones, re-check those whose kind of fact dies fastest first (measured survival)
//   decay   brain-style forgetting: trust = exp(−age / stability); re-check the least trusted first
//   ttl     re-check anything older than a fixed age, oldest first
//   bayes   exact posterior staleness from what is observable now, using no future data:
//           k = commits that touched the source since the memory was stored, and the fact's own
//           record before t0 (value changes per touch), shrunk to its kind (empirical Bayes).
//           P(stale) = 1 − E[(1 − p)^k] = 1 − Π_{j<k} (β + j) / (α + β + j)   (Beta posterior predictive).
//           Expected stale served = Σ_{unchecked} P(stale), so re-checking the top B is optimal.
//   oracle  re-checks exactly the stale ones (a lower bound no policy can beat)
//
// usage: node bench/memory.mjs <corpus-dir> [--budget 0.1] [--samples 400] [--out bench/memory] [--exact]
//   --exact: every count must equal bench/results/memory.json for this budget (a fresh clone reproduces it)
import { readdirSync, statSync, mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join, resolve, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isRepo } from "../node/git.mjs";
import { chronofold, factHistory, halfLife } from "../node/history.mjs";
import { pStale } from "../core/knowers.mjs";

const DAY = 86400000;

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

function valueAt(list, t) {
  for (const e of list) if (e.fromTime <= t && (e.toTime === null || t < e.toTime)) return e;
  return null;
}

function touchCount(commits, paths, t0, t1) {
  let n = 0;
  for (const c of commits) {
    if (c.time <= t0 || c.time > t1) continue;
    if (c.changes.some((ch) => paths.has(ch.path) || (ch.from && paths.has(ch.from)))) n++;
  }
  return n;
}

export { pStale };

function touched(commits, paths, t0, t1) {
  for (const c of commits) {
    if (c.time <= t0 || c.time > t1) continue;
    for (const ch of c.changes) if (paths.has(ch.path) || (ch.from && paths.has(ch.from))) return true;
  }
  return false;
}

/** Replay one repository. Returns { asks, stale: {world, decay, ttl}, rechecks }. */
export function replay(tl, { budget = 0.1, samples = 400, seed = 7, stabilityDays = 180, ttlDays = 90 } = {}) {
  const history = factHistory(tl);
  const commits = tl.commits;
  if (commits.length < 2) return null;
  const start = commits[0].time, end = commits[commits.length - 1].time;
  const hl = halfLife(tl);
  const kindHazard = new Map();
  for (const [qkey, list] of history) {
    const changes = list.length - 1;
    const span = Math.max(DAY, ((list[list.length - 1].toTime ?? end) - list[0].fromTime));
    const kind = list[0].values[0] ? list[0].values[0].kind : "any";
    const k = kindHazard.get(kind) || { changes: 0, span: 0 };
    k.changes += changes; k.span += span;
    kindHazard.set(kind, k);
  }
  const hazard = (kind) => { const k = kindHazard.get(kind); return k ? k.changes / (k.span / DAY) : 0; };
  const rand = rng(seed);
  const asks = [];
  const keys = [...history.keys()];
  if (!keys.length) return null;
  for (let i = 0; i < samples; i++) {
    const qkey = keys[Math.floor(rand() * keys.length)];
    const list = history.get(qkey);
    const lo = Math.max(start, list[0].fromTime);
    const t0 = lo + rand() * (end - lo);
    const t1 = t0 + rand() * (end - t0);
    const m = valueAt(list, t0), truth = valueAt(list, t1);
    if (!m || !truth) continue;
    const sig = (e) => e.values.map((v) => `${v.kind}|${v.lo}|${v.hi}|${v.value}`).sort().join(";");
    asks.push({ qkey, kind: m.values[0].kind, t0, t1, age: (t1 - t0) / DAY, stale: sig(m) !== sig(truth), paths: new Set(m.values.map((v) => v.path)) });
  }
  // bayes: everything below is computed from data strictly before each ask's t0, plus touches in (t0, t1]
  const pathsOf = new Map([...history].map(([q, list]) => [q, new Set(list.flatMap((e) => e.values.map((v) => v.path)))]));
  const kindOf = new Map([...history].map(([q, list]) => [q, list[0].values[0] ? list[0].values[0].kind : "any"]));
  const record = (q, t0) => {
    const list = history.get(q);
    if (list[0].fromTime > t0) return { changes: 0, touches: 0 };
    const changes = list.filter((e, i) => i > 0 && e.fromTime <= t0).length;
    return { changes, touches: Math.max(changes, touchCount(commits, pathsOf.get(q), list[0].fromTime, t0)) };
  };
  for (const a of asks) {
    let kc = 0, kt = 0;
    for (const q of keys) if (kindOf.get(q) === a.kind) { const r = record(q, a.t0); kc += r.changes; kt += r.touches; }
    const rate = (kc + 1) / (kt + 2), strength = 8;
    const own = record(a.qkey, a.t0);
    const alpha = strength * rate + own.changes, beta = strength * (1 - rate) + (own.touches - own.changes);
    a.k = touchCount(commits, a.paths, a.t0, a.t1);
    a.p = pStale(alpha, beta, a.k);
  }
  const B = Math.round(budget * asks.length);
  const result = { asks: asks.length, budget: B, stale: {}, staleIfNever: asks.filter((a) => a.stale).length, halfLifeClaims: hl.n };
  // world: untouched sources are certain; spend the budget on touched ones, fastest-dying kinds first
  const touchedAsks = asks.filter((a) => touched(commits, a.paths, a.t0, a.t1));
  const worldChecks = new Set(touchedAsks.sort((a, b) => hazard(b.kind) - hazard(a.kind)).slice(0, B));
  result.stale.world = asks.filter((a) => a.stale && !worldChecks.has(a)).length;
  // decay: least trusted first
  const decayChecks = new Set(asks.slice().sort((a, b) => Math.exp(-a.age / stabilityDays) - Math.exp(-b.age / stabilityDays)).slice(0, B));
  result.stale.decay = asks.filter((a) => a.stale && !decayChecks.has(a)).length;
  // ttl: older than the limit, oldest first
  const ttlChecks = new Set(asks.filter((a) => a.age > ttlDays).sort((a, b) => b.age - a.age).slice(0, B));
  result.stale.ttl = asks.filter((a) => a.stale && !ttlChecks.has(a)).length;
  result.touched = touchedAsks.length;
  const bayesChecks = new Set(asks.slice().sort((a, b) => b.p - a.p).slice(0, B));
  result.stale.bayes = asks.filter((a) => a.stale && !bayesChecks.has(a)).length;
  result.stale.oracle = Math.max(0, result.staleIfNever - B);
  // calibration: is P(stale) a real probability? Brier score, and expected vs observed stale
  result.brier = asks.reduce((s, a) => s + (a.p - (a.stale ? 1 : 0)) ** 2, 0);
  result.expectedStale = asks.reduce((s, a) => s + a.p, 0);
  return result;
}

export function run(corpus, opts = {}) {
  const rows = [];
  for (const d of readdirSync(corpus).sort()) {
    if (opts.repos && !opts.repos.includes(d)) continue;
    const root = join(corpus, d);
    if (!statSync(root).isDirectory() || !isRepo(root)) continue;
    const r = replay(chronofold(root, { max: opts.maxCommits || 2000 }), opts);
    if (r && r.asks) rows.push({ repo: d, ...r });
  }
  const sum = (k) => rows.reduce((a, r) => a + r.stale[k], 0);
  const asks = rows.reduce((a, r) => a + r.asks, 0);
  return { rows, totals: { asks, staleIfNever: rows.reduce((a, r) => a + r.staleIfNever, 0), world: sum("world"), decay: sum("decay"), ttl: sum("ttl"), bayes: sum("bayes"), oracle: sum("oracle"),
    brier: rows.reduce((a, r) => a + r.brier, 0) / Math.max(1, asks), expectedStale: rows.reduce((a, r) => a + r.expectedStale, 0) } };
}

if (process.argv[1] && basename(process.argv[1]) === "memory.mjs") {
  const args = process.argv.slice(2);
  const flag = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
  const corpus = resolve(args.find((a, i) => !a.startsWith("--") && !(args[i - 1] || "").startsWith("--")) || "../corpus");
  const listed = join(dirname(fileURLToPath(import.meta.url)), "memory-repos.txt");
  const want = flag("repos", existsSync(listed) ? "listed" : "all");
  if (!want) { console.error("--repos needs a value: all, listed, or a comma-separated list"); process.exit(2); }
  const repos = want === "all" ? null : want === "listed" ? readFileSync(listed, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")) : want.split(",");
  const res = run(corpus, { budget: Number(flag("budget", 0.1)), samples: Number(flag("samples", 400)), repos });
  const out = resolve(flag("out", "bench/memory"));
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "memory.json"), JSON.stringify(res, null, 2) + "\n");
  const t = res.totals;
  console.log(`asks ${t.asks} · stale if never re-checked ${t.staleIfNever} · stale served: bayes ${t.bayes}, world ${t.world}, decay ${t.decay}, ttl ${t.ttl} · oracle floor ${t.oracle}`);
  console.log(`calibration: predicted ${t.expectedStale.toFixed(1)} stale, observed ${t.staleIfNever}; Brier ${t.brier.toFixed(4)}`);
  console.log(t.world < Math.min(t.decay, t.ttl) ? "kill test passed: world-speed memory served the fewest stale facts" : "kill test failed: report this as a negative result");
  if (args.includes("--exact")) {
    const recorded = join(dirname(fileURLToPath(import.meta.url)), "results", "memory.json");
    const want = existsSync(recorded) ? JSON.parse(readFileSync(recorded, "utf8")).budgets[Number(flag("budget", 0.1)).toFixed(2)] : null;
    const keys = ["asks", "staleIfNever", "bayes", "world", "decay", "ttl", "oracle"];
    const diff = want ? keys.filter((k) => want[k] !== t[k]) : ["no recorded run for this budget"];
    console.log(diff.length ? `exact: FAIL (${diff.map((k) => (want ? `${k} ${t[k]} vs ${want[k]}` : k)).join(", ")})` : "exact: reproduced the recorded run");
    if (diff.length) process.exitCode = 1;
  }
  console.log(t.bayes <= t.world ? "kill test passed: the posterior policy served no more stale facts than world-speed memory, with no future data" : "kill test failed: the posterior policy lost to world-speed memory; report this as a negative result");
}
