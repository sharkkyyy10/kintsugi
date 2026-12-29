import { test } from "node:test";
import assert from "node:assert/strict";
import { calibrate } from "../bench/calibration.mjs";

test("calibration: mean probability against observed precision, Brier score, bins of at least five", () => {
  const pts = [...Array(10)].map((_, i) => ({ p: 0.9, y: i < 9 ? 1 : 0 })).concat([...Array(5)].map(() => ({ p: 0.3, y: 0 })));
  const r = calibrate(pts);
  assert.equal(r.n, 15);
  assert.ok(Math.abs(r.meanP - (9 + 1.5) / 15) < 1e-12);
  assert.ok(Math.abs(r.precision - 9 / 15) < 1e-12);
  assert.ok(Math.abs(r.brier - (9 * 0.01 + 0.81 + 5 * 0.09) / 15) < 1e-12);
  assert.deepEqual(r.table.map((b) => [b.lo, b.n, b.observed]), [[0.2, 5, 0], [0.8, 10, 0.9]]);
  assert.deepEqual(calibrate([]), { n: 0 });
});
