import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFile } from "../core/extract.mjs";
import { analyze, applyFixes } from "../core/engine.mjs";
import { maxStab, culprits, negativeCycle, overlaps } from "../core/solve.mjs";
import { DRIFT } from "./helpers/project.mjs";

const run = (files) => analyze(Object.entries(files).map(([path, text]) => extractFile({ path, text })));

test("finds every planted crack in the drift project, with repairs", () => {
  const r = run(DRIFT);
  const got = r.diagnostics.map((d) => `${d.code}@${d.path}:${d.line + 1}`).sort();
  assert.deepEqual(got, [
    "contradicted@README.md:3", "contradicted@README.md:3", "contradicted@README.md:4", "contradicted@README.md:4", "contradicted@README.md:4",
    "contradicted@src/auth.ts:3", "disputed@notes/c.md:1", "version-below-minimum@.github/workflows/ci.yml:5",
  ].sort());
  const fixed = applyFixes(r.diagnostics, new Map(Object.entries(DRIFT)));
  const readme = fixed.get("README.md");
  for (const s of ["15 minutes of inactivity", "port 3000", "limited to 5 MB", "`warn`", "Node.js 22.13 or later"]) assert.ok(readme.includes(s), s);
  assert.ok(fixed.get("src/auth.ts").includes("retry up to 3 times"));
  assert.equal(fixed.get("notes/c.md"), "In practice the cache lifetime is 10 minutes.\n");
});

test("a clean project has no cracks and full coverage", () => {
  const fixed = applyFixes(run(DRIFT).diagnostics, new Map(Object.entries(DRIFT)));
  const clean = { ...DRIFT, ...Object.fromEntries(fixed) };
  clean[".github/workflows/ci.yml"] = "jobs:\n  t:\n    strategy:\n      matrix:\n        node-version: [22, 24]\n";
  const r = run(clean);
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.coverage.checkable, 1);
});

test("unit inference: the reading that explains the docs wins", () => {
  const r = run({ "a.go": "var idleTimeout = 900\n", "README.md": "The idle timeout is 15 minutes.\n" });
  assert.equal(r.diagnostics.length, 0);
  const f = r.facts.find((x) => x.key === "idleTimeout");
  assert.equal(f.scaleChosen, 1);
  const r2 = run({ "a.js": "export const IDLE_TIMEOUT = 900000;\n", "README.md": "The idle timeout is 15 minutes.\n" });
  assert.equal(r2.diagnostics.length, 0, "JS reads milliseconds first");
});

test("claims that agree with each other outweigh nothing but are flagged as contested, not wrong", () => {
  const r = run({
    "src/a.ts": "export const SESSION_TTL = 900; // seconds\n",
    "README.md": "Sessions last 30 minutes.\n",
    "docs/a.md": "A session lasts 30 minutes.\n",
    "docs/b.md": "The session TTL is 30 minutes.\n",
    "docs/c.md": "Sessions expire after 30 minutes.\n",
  });
  assert.ok(r.diagnostics.every((d) => d.code === "contested"));
  assert.ok(r.diagnostics.length >= 3);
});

test("documented invariants are enforced with difference logic", () => {
  const r = run({
    "src/a.ts": "export const REQUEST_TIMEOUT_SECONDS = 60;\nexport const SESSION_TTL_SECONDS = 30;\n",
    "README.md": "The request timeout must be shorter than the session TTL.\n",
  });
  const d = r.diagnostics.find((x) => x.code === "invariant-violated");
  assert.ok(d, "violation reported");
  assert.match(d.message, /REQUEST_TIMEOUT_SECONDS \(60 s\) should be less than SESSION_TTL_SECONDS \(30 s\)/);
  const ok = run({ "src/a.ts": "export const REQUEST_TIMEOUT_SECONDS = 10;\nexport const SESSION_TTL_SECONDS = 30;\n", "README.md": "The request timeout must be shorter than the session TTL.\n" });
  assert.equal(ok.diagnostics.length, 0);
});

test("the default-only rule: docs about defaults are checked against defaults", () => {
  const r = run({
    "src/a.ts": "export const REQUEST_TIMEOUT_SECONDS = 30;\n",
    "config/production.yml": "request:\n  timeout: 120s\n",
    "README.md": "The request timeout defaults to 30 seconds.\n",
  });
  assert.equal(r.diagnostics.length, 0);
});

// ---- exactness of the culprit solver against brute force

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

test("max-stab equals brute-force optimum on 2,000 random instances (Helly)", () => {
  const rand = rng(7);
  for (let t = 0; t < 2000; t++) {
    const n = 1 + Math.floor(rand() * 7);
    const items = Array.from({ length: n }, () => {
      const a = Math.floor(rand() * 20), b = a + Math.floor(rand() * 6);
      return { lo: a, hi: b, weight: 1 + Math.floor(rand() * 9) };
    });
    let best = 0;
    for (let mask = 0; mask < 1 << n; mask++) {
      let lo = -Infinity, hi = Infinity, w = 0;
      for (let i = 0; i < n; i++) if (mask & (1 << i)) { lo = Math.max(lo, items[i].lo); hi = Math.min(hi, items[i].hi); w += items[i].weight; }
      if (lo <= hi) best = Math.max(best, w);
    }
    const r = maxStab(items);
    assert.equal(r.weight, best, `instance ${t}`);
    const c = culprits(items);
    const kept = [...c.keep].map((i) => items[i]);
    assert.ok(kept.every((a) => kept.every((b) => overlaps(a, b))), "kept claims agree");
  }
});

test("negative cycle = unsatisfiable core", () => {
  const sat = negativeCycle(["Z", "A", "B"], [{ from: "Z", to: "A", c: 10 }, { from: "A", to: "Z", c: -10 }, { from: "Z", to: "B", c: 30 }, { from: "B", to: "Z", c: -30 }, { from: "B", to: "A", c: 0, strict: true }]);
  assert.equal(sat, null);
  const unsat = negativeCycle(["Z", "A", "B"], [{ from: "Z", to: "A", c: 60 }, { from: "A", to: "Z", c: -60 }, { from: "Z", to: "B", c: 30 }, { from: "B", to: "Z", c: -30 }, { from: "B", to: "A", c: 0, strict: true }]);
  assert.ok(unsat && unsat.length >= 2);
  const tie = negativeCycle(["Z", "A", "B"], [{ from: "Z", to: "A", c: 30 }, { from: "A", to: "Z", c: -30 }, { from: "Z", to: "B", c: 30 }, { from: "B", to: "Z", c: -30 }, { from: "B", to: "A", c: 0, strict: true }]);
  assert.ok(tie, "equal values violate a strict rule");
});
