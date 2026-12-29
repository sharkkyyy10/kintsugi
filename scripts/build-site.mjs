#!/usr/bin/env node
// Build the static site: page files + the engine (copied verbatim) + the latest benchmark.
import { cpSync, mkdirSync, rmSync, existsSync, readdirSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "site", "dist");
rmSync(DIST, { recursive: true, force: true });
mkdirSync(join(DIST, "core"), { recursive: true });
mkdirSync(join(DIST, "data"), { recursive: true });
cpSync(join(ROOT, "site", "src"), DIST, { recursive: true });
for (const f of readdirSync(join(ROOT, "core"))) if (f.endsWith(".mjs")) copyFileSync(join(ROOT, "core", f), join(DIST, "core", f));
const bench = join(ROOT, "bench", "results", "results.json");
if (existsSync(bench)) copyFileSync(bench, join(DIST, "data", "bench.json"));
// the model benchmark without its per-question records, and the sizes the page labels models with (never their names)
const models = join(ROOT, "bench", "models", "models.json");
if (existsSync(models)) {
  const { records, ...summary } = JSON.parse(readFileSync(models, "utf8"));
  const sizesFile = join(ROOT, "bench", "models", "sizes.json");
  summary.sizes = existsSync(sizesFile) ? JSON.parse(readFileSync(sizesFile, "utf8")) : {};
  writeFileSync(join(DIST, "data", "models.json"), JSON.stringify(summary) + "\n");
}
for (const f of ["memory.json", "calibration.json"]) { const p = join(ROOT, "bench", "results", f); if (existsSync(p)) copyFileSync(p, join(DIST, "data", f)); }
const kill = join(ROOT, "bench", "killtests.json");
if (existsSync(kill)) copyFileSync(kill, join(DIST, "data", "killtests.json"));
console.log(`site built: ${DIST}`);
