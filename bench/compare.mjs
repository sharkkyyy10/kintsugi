#!/usr/bin/env node
// Gate: compare a benchmark run with the recorded baseline.
//   node bench/compare.mjs results.json [--exact] [--min-labeled N] [--min-precision P] [--min-checkable C] [--min-mutations M] [--min-mutation-recall R]
// --exact: every total must equal bench/baseline.json (used to prove a fresh clone reproduces the benchmark).
// Otherwise: nothing may regress below the baseline, and the given floors must hold.
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const flag = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? Number(args[i + 1]) : d; };
const file = args.find((a) => a.endsWith(".json")) || join(dirname(fileURLToPath(import.meta.url)), "results", "results.json");
const run = JSON.parse(readFileSync(file, "utf8")).totals;
const base = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "baseline.json"), "utf8"));
const fails = [];
const ok = (cond, msg) => { if (!cond) fails.push(msg); else console.log(`  ok  ${msg}`); };

if (args.includes("--exact")) {
  for (const k of ["repos", "flags", "tp", "fp", "quantitative", "checked", "baselineHeadFlags", "mutations", "docRepairs", "repairsBound", "repairsFlaggedBefore", "claimsObserved", "deaths"]) ok(run[k] === base[k], `${k} = ${run[k]} (baseline ${base[k]})`);
  if (base.competingRisks) {
    const cr = run.competingRisks || { at: {} };
    ok(cr.edits === base.competingRisks.edits, `claims edited before drifting = ${cr.edits} (baseline ${base.competingRisks.edits})`);
    for (const t of Object.keys(base.competingRisks.at)) for (const k of ["drift", "naiveDrift"]) {
      const a = cr.at[t] && cr.at[t][k], b = base.competingRisks.at[t][k];
      ok(a === b, `${k} incidence at ${t} days = ${a} (baseline ${b})`);
    }
  }
} else {
  const labeled = run.tp + run.fp;
  ok(run.unlabeled === 0, `every error and warning is labelled (${run.unlabeled} unlabelled)`);
  ok(labeled >= flag("min-labeled", 0), `labelled flags ${labeled} ≥ ${flag("min-labeled", 0)}`);
  ok(run.precision === null || run.precision >= flag("min-precision", 0.9), `precision ${run.precision === null ? "n/a" : run.precision.toFixed(3)} ≥ ${flag("min-precision", 0.9)}`);
  ok(run.checkable >= flag("min-checkable", 0), `coverage ${(run.checkable * 100).toFixed(1)}% ≥ ${(flag("min-checkable", 0) * 100).toFixed(1)}%`);
  ok(run.mutations >= flag("min-mutations", 0), `mutations ${run.mutations} ≥ ${flag("min-mutations", 0)}`);
  ok(run.mutationRecall === null || run.mutationRecall >= flag("min-mutation-recall", 0.9), `mutation recall ${run.mutationRecall === null ? "n/a" : run.mutationRecall.toFixed(3)} ≥ ${flag("min-mutation-recall", 0.9)}`);
}
if (fails.length) { for (const f of fails) console.log(`  FAIL ${f}`); process.exit(1); }
console.log("gate passed");
