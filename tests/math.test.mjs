// The mathematics of Kintsugi, each closed form checked against an independent brute-force answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { posterior, maxStab } from "../core/solve.mjs";
import { competence, logOdds, WEIGHTS, RELIABILITY } from "../core/reliability.mjs";
import { aalenJohansen, kaplanMeier } from "../core/survival.mjs";
import { pStale, dateSupport } from "../core/knowers.mjs";
import { parseExpr, decideRule, dimension, singleUse, evalInterval } from "../core/interval.mjs";
import { cascade, simulate, wilson, countTransitions } from "../core/cascade.mjs";
import { Workspace } from "../node/workspace.mjs";

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const sigmoid = (w) => 1 / (1 + Math.exp(-w));

test("weights are the log-odds of measured competence (Nitzan–Paroush)", () => {
  for (const [k, p] of Object.entries(RELIABILITY)) assert.ok(Math.abs(WEIGHTS[k] - logOdds(p)) < 1e-12, k);
  assert.ok(WEIGHTS.code > WEIGHTS.config && WEIGHTS.config > WEIGHTS.comment && WEIGHTS.doc > WEIGHTS.answer && WEIGHTS.answer > 0);
  // Beta posterior mean: prior (9, 1) plus 11 right / 3 wrong measured on the corpus
  assert.ok(Math.abs(competence("doc") - 20 / 24) < 1e-12);
});

test("exact posterior equals brute-force Bayes over every candidate value", () => {
  const r = rng(42);
  for (let trial = 0; trial < 300; trial++) {
    const n = 2 + Math.floor(r() * 5);
    const items = Array.from({ length: n }, () => {
      const a = Math.floor(r() * 6), w = r() < 0.5 ? 0 : Math.floor(r() * 3);
      return { lo: a, hi: a + w, weight: logOdds(0.55 + r() * 0.44) };
    });
    const post = posterior(items);
    // brute force: candidate true values on a fine grid (points and gap midpoints), each distinct
    // membership pattern is one hypothesis, plus "every claim is wrong"
    const seen = new Map();
    for (let x = -1; x <= 10; x += 0.25) {
      const members = items.map((it, i) => (it.lo <= x && x <= it.hi ? i : -1)).filter((i) => i >= 0);
      const key = members.join(",");
      if (!seen.has(key)) seen.set(key, members);
    }
    seen.set("", []);
    let z = 0;
    const wrong = new Array(n).fill(0);
    for (const members of seen.values()) {
      let lp = 0;
      items.forEach((it, i) => { const p = sigmoid(it.weight); lp += Math.log(members.includes(i) ? p : 1 - p); });
      const w = Math.exp(lp);
      z += w;
      items.forEach((_, i) => { if (!members.includes(i)) wrong[i] += w; });
    }
    post.pWrong.forEach((p, i) => assert.ok(Math.abs(p - wrong[i] / z) < 1e-9, `trial ${trial} claim ${i}: ${p} vs ${wrong[i] / z}`));
    // the MAP cell is the maximum-weight stabbing region
    assert.ok(Math.abs(post.map.score - Math.max(0, maxStab(items).weight)) < 1e-9);
  }
});

test("Aalen–Johansen: equals 1 − KM without competing events, never exceeds it with them, and adds up", () => {
  const r = rng(7);
  const single = Array.from({ length: 200 }, () => ({ duration: Math.floor(r() * 500), cause: r() < 0.3 ? "drift" : null }));
  const aj1 = aalenJohansen(single);
  const km = kaplanMeier(single.map((x) => ({ duration: x.duration, event: x.cause === "drift" })));
  for (const t of [50, 200, 499]) assert.ok(Math.abs(aj1.at("drift", t) - aj1.naive(t)) < 1e-12);
  assert.equal(km.n, 200);
  const both = Array.from({ length: 400 }, () => ({ duration: Math.floor(r() * 500), cause: r() < 0.15 ? "drift" : r() < 0.6 ? "edit" : null }));
  const aj = aalenJohansen(both);
  const allKm = kaplanMeier(both.map((x) => ({ duration: x.duration, event: !!x.cause })));
  for (const t of [30, 120, 300, 499]) {
    assert.ok(aj.at("drift", t) <= aj.naive(t) + 1e-12, `t=${t}`);
    let s = 1; for (const p of allKm.curve) if (p.t <= t) s = p.s;
    assert.ok(Math.abs(aj.at("drift", t) + aj.at("edit", t) + s - 1) < 1e-9, "CIFs plus overall survival sum to 1");
  }
});

test("posterior staleness matches numerical integration over the Beta prior", () => {
  const lbeta = (a, b) => { let s = 0; const n = 20000; for (let i = 0; i < n; i++) { const x = (i + 0.5) / n; s += x ** (a - 1) * (1 - x) ** (b - 1); } return s / n; };
  for (const [a, b, k] of [[1, 9, 1], [2.5, 7.3, 4], [0.8, 3, 12], [5, 5, 0]]) {
    const exact = pStale(a, b, k);
    const numeric = 1 - lbeta(a, b + k) / lbeta(a, b);
    assert.ok(Math.abs(exact - numeric) < 2e-3, `${a},${b},${k}: ${exact} vs ${numeric}`);
  }
  assert.equal(pStale(3, 3, 0), 0);
  assert.ok(pStale(1, 9, 1) < pStale(1, 9, 5) && pStale(1, 9, 5) < 1);
});

test("interval rules: Moore exactness, the dependency problem, bisection and dimensions", () => {
  const P = parseExpr;
  const env = { t: { lo: 30, hi: 30, kind: "time" }, n: { lo: 3, hi: 3, kind: "number" }, d: { lo: 60, hi: 60, kind: "time" }, x: { lo: 0, hi: 1, kind: "number" } };
  assert.equal(decideRule(P("t * n"), "<", P("d"), env).verdict, "broken");
  assert.equal(decideRule(P("t times n"), "<", P("120"), env).verdict, "holds");
  assert.equal(decideRule(P("x"), "<", P("0.5"), env).verdict, "at-risk");
  assert.equal(singleUse(P("x - x")), false);
  assert.deepEqual(evalInterval(P("x - x"), env), { lo: -1, hi: 1 }); // the naive enclosure is too wide…
  assert.equal(decideRule(P("x - x"), "<", P("0.5"), env).verdict, "holds"); // …bisection proves the truth
  assert.equal(decideRule(P("x * (1 - x)"), "<=", P("0.26"), env).verdict, "holds");
  assert.equal(decideRule(P("x * (1 - x)"), "<=", P("0.25"), env).verdict, "unknown"); // tangent: honest
  assert.throws(() => dimension(P("t + n"), env), /adds time to a plain number/);
  assert.deepEqual(dimension(P("t * n / d"), env), {});
  assert.equal(P("a * (b"), null);
});

test("rules in docs and in .kintsugi/rules.md are decided against code values with units", () => {
  const dir = mkdtempSync(join(tmpdir(), "kin-rules-"));
  mkdirSync(join(dir, "src"));
  mkdirSync(join(dir, ".kintsugi"));
  writeFileSync(join(dir, "src", "client.ts"), "export const READ_TIMEOUT = 30_000; // ms\nexport const MAX_RETRIES = 3;\nexport const REQUEST_DEADLINE_MS = 60000;\nexport const POOL_SIZE = 10;\n");
  writeFileSync(join(dir, "README.md"), "# c\n\nThe total retry time, `READ_TIMEOUT` × `MAX_RETRIES`, must be less than `REQUEST_DEADLINE_MS`.\n\n`POOL_SIZE * MAX_RETRIES` must not exceed 40.\n\n`READ_TIMEOUT + MAX_RETRIES` should be less than `REQUEST_DEADLINE_MS`.\n");
  writeFileSync(join(dir, ".kintsugi", "rules.md"), "# Invariants\n\n`POOL_SIZE` × `MAX_RETRIES` must not exceed 20.\n");
  const r = new Workspace(dir).load().analyze();
  const codes = r.diagnostics.map((d) => `${d.path}:${d.code}`).sort();
  assert.deepEqual(codes, [".kintsugi/rules.md:rule-broken", "README.md:rule-broken", "README.md:rule-ill-typed"]);
  assert.match(r.diagnostics.find((d) => d.path === "README.md" && d.code === "rule-broken").message, /1\.5 min.*not less than/);
});

test("every crack carries an exact P(wrong)", () => {
  const dir = mkdtempSync(join(tmpdir(), "kin-post-"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "auth.ts"), "export const MAX_RETRIES = 5;\n");
  writeFileSync(join(dir, "README.md"), "# a\n\nThe client retries up to 3 times (`MAX_RETRIES`).\n");
  const r = new Workspace(dir).load().analyze();
  const d = r.diagnostics.find((x) => x.code === "contradicted");
  const code = Math.exp(WEIGHTS.code), doc = Math.exp(WEIGHTS.doc);
  assert.ok(Math.abs(d.pWrong - (code + 1) / (code + doc + 1)) < 1e-9);
});

test("knowledge date: the support interval contains the snapshot and widens with noise", () => {
  const D = 86400000, now = 1000 * D;
  const history = new Map(), answers = [];
  for (let i = 1; i <= 8; i++) {
    history.set(`q${i}`, [{ fromTime: 0, toTime: 100 * i * D, values: [{ kind: "number", lo: 1, hi: 1 }] }, { fromTime: 100 * i * D, toTime: null, values: [{ kind: "number", lo: 2, hi: 2 }] }]);
    const v = 100 * i < 450 ? 2 : 1; // a model that saw the project on day 450
    answers.push({ qkey: `q${i}`, kind: "number", lo: v, hi: v });
  }
  const clean = dateSupport(answers, history, now);
  assert.ok(clean.from <= 450 * D && 450 * D <= clean.to);
  assert.equal(clean.best.from, 400 * D);
  answers[7] = { qkey: "q8", kind: "number", lo: 2, hi: 2 }; // one wrong-era answer
  const noisy = dateSupport(answers, history, now);
  assert.ok(noisy.to - noisy.from >= clean.to - clean.from);
  assert.ok(noisy.from <= 450 * D && 450 * D <= noisy.to);
});

test("snowballing: the branching estimate recovers ρ, cascade size and crack arrest", () => {
  const raw = cascade(simulate({ p0: 0.08, p1: 0.55, responses: 3000 }));
  assert.ok(Math.abs(raw.rho - 0.47) < 0.04, `rho ${raw.rho}`);
  assert.ok(Math.abs(raw.expectedCascade - 1 / 0.53) < 0.2);
  assert.ok(raw.p1.lo <= 0.55 && 0.55 <= raw.p1.hi);
  const healed = simulate({ p0: 0.08, p1: 0.55, pH: 0.12, responses: 3000, splice: true });
  healed.afterCrack = simulate({ p0: 0.08, p1: 0.55, responses: 3000, seed: 9 }).afterCrack;
  const c = cascade(healed);
  assert.ok(Math.abs(c.arrest - (0.55 - 0.12) / (0.55 - 0.08)) < 0.08, `arrest ${c.arrest}`);
  const w = wilson(0, 10);
  assert.ok(w.lo === 0 && w.hi > 0.2 && w.hi < 0.35);
  const counts = countTransitions([{ cracked: false }, { cracked: true, spliced: true }, { cracked: false }, { cracked: true }, { cracked: true }]);
  assert.deepEqual(counts, { afterClean: { n: 2, k: 2 }, afterCrack: { n: 1, k: 1 }, afterSplice: { n: 1, k: 0 } });
});
