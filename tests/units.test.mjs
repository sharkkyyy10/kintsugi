import { test } from "node:test";
import assert from "node:assert/strict";
import { parseQuantity, formatQuantity, lowestVersion, versionSpan, encodeVersion, lookupUnit } from "../core/units.mjs";

test("compact config quantities", () => {
  assert.equal(parseQuantity("15m").value, 900);
  assert.equal(parseQuantity("1h30m").value, 5400);
  assert.equal(parseQuantity("500ms").value, 0.5);
  assert.equal(parseQuantity("512Mi").lo, 512 * 2 ** 20);
  assert.equal(parseQuantity("30 seconds").value, 30);
  assert.equal(parseQuantity("10%").lo, 0.1);
  assert.equal(parseQuantity("42").kind, "number");
  assert.equal(parseQuantity("15m", { hint: "length" }).kind, "length");
  assert.equal(parseQuantity("512M", { hint: "time" }), null);
});

test("decimal-or-binary units become an interval covering both readings", () => {
  const q = parseQuantity("1.5 GB");
  assert.equal(q.lo, 1.5e9);
  assert.equal(q.hi, 1.5 * 2 ** 30);
});

test("display keeps the reader's style and picks tidy units", () => {
  assert.equal(formatQuantity(900, "time", lookupUnit("minutes")), "15 minutes");
  assert.equal(formatQuantity(900, "time", lookupUnit("min")), "15 min");
  assert.equal(formatQuantity(900, "time", lookupUnit("ms")), "15 min");
  assert.equal(formatQuantity(60, "time", lookupUnit("minute")), "1 minute");
  assert.equal(formatQuantity(5e6, "data"), "5 MB");
});

test("version ranges reduce to their minimum", () => {
  assert.equal(lowestVersion(">=22.13"), encodeVersion(22, 13));
  assert.equal(lowestVersion("^20"), encodeVersion(20));
  assert.equal(lowestVersion("18 || 20"), encodeVersion(18));
  assert.equal(lowestVersion(">=3.10,<4".replace(",", " ")), encodeVersion(3, 10));
  assert.equal(lowestVersion("lts/*"), null);
  assert.deepEqual(versionSpan("18"), { lo: encodeVersion(18), hi: encodeVersion(18, 999, 999) });
});
