// The browser extension, end to end in a real Chromium: load a project, select an answer on a page, mend it in gold.
// Skipped when no Chromium-family browser that loads unpacked extensions is present, or before the package is built.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, cpSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BUILT = join(ROOT, "dist", "browser", "kintsugi");
// Branded Chrome no longer accepts --load-extension; Chromium does.
const browserPath = process.env.CHROMIUM_PATH || ["/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p));
let puppeteer = null;
try { puppeteer = (await import("puppeteer-core")).default; } catch { /* optional */ }
const skip = !browserPath || !puppeteer ? "no Chromium or puppeteer-core" : !existsSync(join(BUILT, "background.js")) ? "extension not built (node scripts/build-clients.mjs browser)" : false;

test("browser extension: a selected answer is mended in gold against the project", { skip, timeout: 120000 }, async () => {
  const ext = mkdtempSync(join(tmpdir(), "kintsugi-ext-"));
  cpSync(BUILT, ext, { recursive: true });
  // test-only: let the extension inject into the local fixture page without a user gesture
  const manifest = JSON.parse(readFileSync(join(ext, "manifest.json"), "utf8"));
  manifest.host_permissions = [...manifest.host_permissions, "http://127.0.0.1/*"];
  writeFileSync(join(ext, "manifest.json"), JSON.stringify(manifest));
  const page = `<!doctype html><title>answer</title><p id="a">The session TTL is 30 minutes, so users are signed out after half an hour.</p>`;
  const server = createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(page); });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const browser = await puppeteer.launch({ executablePath: browserPath, headless: "new", args: ["--no-sandbox", `--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  try {
    const target = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().endsWith("background.js"), { timeout: 30000 });
    const worker = await target.worker();
    await worker.evaluate((files) => globalThis.kintsugi.loadProject(files), [
      { path: "src/auth.ts", text: "export const SESSION_TTL_SECONDS = 900;\n" },
      { path: "README.md", text: "# demo\n" },
    ]);
    const tab = await browser.newPage();
    await tab.goto(url);
    const selected = await tab.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById("a")); const s = getSelection(); s.removeAllRanges(); s.addRange(r); return s.toString(); });
    const view = await worker.evaluate(async (u, text) => { const [t] = await chrome.tabs.query({ url: u + "*" }); return globalThis.kintsugi.mendInTab(t.id, text); }, url, selected);
    assert.equal(view.seams, 1, "one false figure");
    await tab.waitForFunction(() => document.getElementById("kintsugi-overlay")?.shadowRoot?.querySelector("ins"), { timeout: 10000 });
    const shown = await tab.evaluate(() => { const r = document.getElementById("kintsugi-overlay").shadowRoot; return { del: r.querySelector("del").textContent, ins: r.querySelector("ins").textContent, text: r.textContent }; });
    assert.equal(shown.del, "30 minutes");
    assert.equal(shown.ins, "15 minutes");
    assert.match(shown.text, /src\/auth\.ts/, "the source of the truth is shown");
  } finally {
    await browser.close();
    server.close();
    rmSync(ext, { recursive: true, force: true });
  }
});

test("browser extension: the shipped manifest asks only for GitHub", () => {
  const m = JSON.parse(readFileSync(join(ROOT, "clients", "browser", "manifest.json"), "utf8"));
  assert.equal(m.manifest_version, 3);
  assert.deepEqual(m.permissions.sort(), ["activeTab", "contextMenus", "scripting", "storage"]);
  assert.deepEqual(m.host_permissions, ["https://api.github.com/*", "https://raw.githubusercontent.com/*"]);
});

test("browser extension: a public repository is read through GitHub only, docs first, within the file cap", async () => {
  const { readRepository } = await import("../clients/browser/src/project.mjs");
  const asked = [];
  const tree = { sha: "abc", tree: [{ type: "blob", path: "src/a.ts", size: 10 }, { type: "blob", path: "README.md", size: 10 }, { type: "blob", path: "node_modules/x.js", size: 10 }] };
  const fake = async (u) => { asked.push(u); const json = (b) => ({ ok: true, json: async () => b, text: async () => String(b) }); if (u.endsWith("/repos/o/r")) return json({ default_branch: "main" }); if (u.includes("/git/trees/")) return json(tree); return { ok: true, text: async () => `text of ${u.split("/").pop()}` }; };
  const p = await readRepository("https://github.com/o/r.git", { fetchImpl: fake });
  assert.equal(p.repo, "o/r");
  assert.equal(p.sha, "abc");
  assert.deepEqual(p.files.map((f) => f.path).sort(), ["README.md", "src/a.ts"]);
  assert.ok(asked.every((u) => u.startsWith("https://api.github.com/") || u.startsWith("https://raw.githubusercontent.com/")));
  await assert.rejects(readRepository("not a repo", { fetchImpl: fake }), /owner\/name/);
});

test("review 3: repository names, empty repositories, branch names with slashes, unchanged trees", async () => {
  const { readRepository } = await import("../clients/browser/src/project.mjs");
  const urls = [];
  const fake = (tree, status = 200) => async (u) => { urls.push(u); if (u.endsWith("/repos/acme/tool")) return { ok: true, json: async () => ({ default_branch: "release/v1" }) }; if (u.includes("/git/trees/")) return { ok: status === 200, status, json: async () => tree }; return { ok: true, text: async () => "x" }; };
  const p = await readRepository("https://github.com/acme/tool.git/", { fetchImpl: fake({ sha: "s1", tree: [{ type: "blob", path: "README.md", size: 1 }] }) });
  assert.equal(p.repo, "acme/tool");
  assert.ok(urls.some((u) => u.includes("/acme/tool/release/v1/README.md")), "a slash in a branch name stays a path separator");
  for (const bad of ["acme/..", "../..", "./x"]) await assert.rejects(readRepository(bad, { fetchImpl: fake({}) }), /owner\/name/);
  await assert.rejects(readRepository("acme/tool", { fetchImpl: fake({}, 409) }), /empty/);
  urls.length = 0;
  const again = await readRepository("acme/tool", { fetchImpl: fake({ sha: "s1", tree: [] }), previous: p });
  assert.equal(again, p, "an unchanged tree is not read again");
  assert.ok(!urls.some((u) => u.startsWith("https://raw.githubusercontent.com/")));
});
