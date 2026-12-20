#!/usr/bin/env node
// Build the static site: page files + the engine (copied verbatim) + the latest benchmark.
import { cpSync, mkdirSync, rmSync, existsSync, readdirSync, copyFileSync } from "node:fs";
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
console.log(`site built: ${DIST}`);
