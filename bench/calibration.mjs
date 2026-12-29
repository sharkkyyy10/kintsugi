#!/usr/bin/env node
// Are the odds honest? Among the labelled errors and warnings, a calibrated P(wrong) averages about the
// observed precision. Prints n, mean P(wrong), precision, the Brier score and a reliability table (bins
// holding at least 5 flags). With --refit it also counts, per source class, the anchored claims that the
// code supports (right) and the labelled cracks (wrong), which is what core/reliability.mjs MEASURED holds.
//
// usage: node bench/calibration.mjs <corpus-dir> [--labels bench/labels.json] [--refit] [--out file.json]
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Workspace } from "../node/workspace.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const corpus = resolve(args.find((a, i) => !a.startsWith("--") && !(args[i - 1] || "").startsWith("--")) || "../corpus");

/** Calibration of predicted probabilities p against outcomes y (1 = the flag was a real crack). */
export function calibrate(points, { bins = 5, minPerBin = 5 } = {}) {
  const n = points.length;
  if (!n) return { n: 0 };
  const meanP = points.reduce((a, x) => a + x.p, 0) / n;
  const precision = points.reduce((a, x) => a + x.y, 0) / n;
  const brier = points.reduce((a, x) => a + (x.p - x.y) ** 2, 0) / n;
  const table = [];
  for (let b = 0; b < bins; b++) {
    const lo = b / bins, hi = (b + 1) / bins;
    const inBin = points.filter((x) => x.p >= lo && (x.p < hi || (b === bins - 1 && x.p <= 1)));
    if (inBin.length < minPerBin) continue;
    table.push({ lo, hi, n: inBin.length, meanP: inBin.reduce((a, x) => a + x.p, 0) / inBin.length, observed: inBin.reduce((a, x) => a + x.y, 0) / inBin.length });
  }
  return { n, meanP, precision, gap: Math.abs(meanP - precision), brier, table };
}

if (process.argv[1] && process.argv[1].endsWith("calibration.mjs")) {
  const labels = JSON.parse(readFileSync(resolve(flag("labels", join(HERE, "labels.json"))), "utf8"));
  const points = [], counts = {};
  const tally = (cls, k) => { counts[cls] = counts[cls] || { right: 0, wrong: 0 }; counts[cls][k]++; };
  const repos = args.includes("--refit") ? null : Object.keys(labels);
  for (const repo of repos || Object.keys(labels)) {
    const root = join(corpus, repo);
    if (!existsSync(root)) continue;
    const r = new Workspace(root).load().analyze();
    const lab = labels[repo] || {};
    for (const d of r.diagnostics) {
      if (d.severity !== "error" && d.severity !== "warning") continue;
      const label = lab[`${d.path}:${d.line + 1}:${d.code}`];
      if (!label || d.pWrong == null) continue;
      points.push({ repo, key: `${d.path}:${d.line + 1}:${d.code}`, p: d.pWrong, y: label === "tp" ? 1 : 0 });
      const c = r.claims.find((x) => x.id === d.claimId);
      if (c) tally(c.cls, label === "tp" ? "wrong" : "right");
    }
    // the claims the code confirms: anchored, checked, and supported
    for (const c of r.claims) if (c.status === "ok" && c.support && c.support.length && ["doc", "comment", "note", "table"].includes(c.cls)) tally(c.cls, "right");
  }
  const result = calibrate(points);
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  console.log(`n ${result.n} · mean P(wrong) ${pct(result.meanP)} · precision ${pct(result.precision)} · gap ${pct(result.gap)} · Brier ${result.brier.toFixed(4)}`);
  for (const b of result.table) console.log(`  P(wrong) ${b.lo.toFixed(1)}–${b.hi.toFixed(1)}: ${b.n} flags, mean ${pct(b.meanP)}, real ${pct(b.observed)}`);
  if (!result.table.length) console.log("  (no bin holds 5 flags)");
  console.log(`counts per class (labelled repositories): ${JSON.stringify(counts)}`);
  if (flag("out", null)) writeFileSync(flag("out", null), JSON.stringify({ ...result, points, counts }, null, 2) + "\n");
}
