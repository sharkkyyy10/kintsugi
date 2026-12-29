#!/usr/bin/env node
// Package the editor clients into dist/: a VS Code .vsix and an Obsidian plugin zip.
// usage: node scripts/build-clients.mjs [vscode] [obsidian] [browser]
import { cpSync, mkdirSync, rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "dist");
const want = process.argv.slice(2);
const all = !want.length;
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const version = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version;
mkdirSync(DIST, { recursive: true });

if (all || want.includes("vscode")) {
  const dir = join(ROOT, "clients", "vscode");
  rmSync(join(dir, "server"), { recursive: true, force: true });
  for (const d of ["bin", "core", "node"]) cpSync(join(ROOT, d), join(dir, "server", d), { recursive: true });
  writeFileSync(join(dir, "server", "package.json"), JSON.stringify({ type: "module" }) + "\n");
  cpSync(join(ROOT, "LICENSE"), join(dir, "LICENSE"));
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  pkg.version = version;
  writeFileSync(join(dir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");
  execFileSync(npm, ["install", "--omit=dev", "--no-audit", "--no-fund"], { cwd: dir, stdio: "inherit" });
  execFileSync(npx, ["--yes", "@vscode/vsce@3", "package", "--out", join(DIST, `kintsugi-vscode-${version}.vsix`)], { cwd: dir, stdio: "inherit" });
}

if (all || want.includes("obsidian")) {
  const dir = join(ROOT, "clients", "obsidian");
  const out = join(DIST, "obsidian", "kintsugi");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  execFileSync(npx, ["--yes", "esbuild@0.24", join(dir, "src", "main.mjs"), "--bundle", "--format=cjs", "--platform=node", "--target=es2020",
    "--external:obsidian", "--external:@codemirror/view", "--external:@codemirror/state", `--outfile=${join(out, "main.js")}`], { stdio: "inherit" });
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  manifest.version = version;
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  cpSync(join(dir, "styles.css"), join(out, "styles.css"));
  if (existsSync("/usr/bin/zip") || process.platform !== "win32") {
    try { execFileSync("zip", ["-qr", join(DIST, `kintsugi-obsidian-${version}.zip`), "kintsugi"], { cwd: join(DIST, "obsidian") }); } catch { console.log("zip not available; plugin folder is in dist/obsidian/kintsugi"); }
  }
}
if (all || want.includes("browser")) {
  const dir = join(ROOT, "clients", "browser");
  const out = join(DIST, "browser", "kintsugi");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  for (const [src, dst] of [["background.mjs", "background.js"], ["options.mjs", "options.js"]]) {
    execFileSync(npx, ["--yes", "esbuild@0.24", join(dir, "src", src), "--bundle", "--format=esm", "--platform=browser", "--target=chrome120", `--outfile=${join(out, dst)}`], { stdio: "inherit" });
  }
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  manifest.version = version;
  writeFileSync(join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  cpSync(join(dir, "options.html"), join(out, "options.html"));
  cpSync(join(ROOT, "LICENSE"), join(out, "LICENSE"));
  try { execFileSync("zip", ["-qr", join(DIST, `kintsugi-browser-${version}.zip`), "kintsugi"], { cwd: join(DIST, "browser") }); } catch { console.log("zip not available; the extension folder is in dist/browser/kintsugi"); }
}
console.log("clients built in dist/");
