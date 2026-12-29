// Adversarial fixtures: small doc + code pairs built to trip the checker, each reviewed by hand.
// A fixture lists exactly the contradictions a careful maintainer would report. One marked
// "known-miss" is a real drift the engine does not catch yet: it is reported as a todo, not hidden.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractFile } from "../core/extract.mjs";
import { analyze } from "../core/engine.mjs";

const DIR = fileURLToPath(new URL("./adversarial/", import.meta.url));

for (const cat of readdirSync(DIR).sort()) {
  for (const f of readdirSync(join(DIR, cat)).filter((x) => x.endsWith(".json")).sort()) {
    const { files, expect, status, note = "" } = JSON.parse(readFileSync(join(DIR, cat, f), "utf8"));
    test(`${cat}/${f} ${note}`.trim(), { todo: status === "known-miss" }, () => {
      const r = analyze(Object.entries(files).map(([path, text]) => extractFile({ path, text })));
      const got = r.diagnostics.filter((d) => d.severity === "error" || d.severity === "warning").map((d) => `${d.path}:${d.line + 1}:${d.code}`).sort();
      assert.deepStrictEqual(got, expect.map((e) => `${e.path}:${e.line}:${e.code}`).sort());
    });
  }
}
