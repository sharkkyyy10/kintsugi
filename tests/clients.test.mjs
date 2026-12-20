// Load the editor clients exactly as their hosts would, with the host APIs stubbed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Module from "node:module";
import { existsSync, readFileSync, copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { DRIFT } from "./helpers/project.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function withStubs(stubs, fn) {
  const orig = Module._load;
  Module._load = function (req, parent, isMain) { return req in stubs ? stubs[req] : orig.call(this, req, parent, isMain); };
  try { return fn(); } finally { Module._load = orig; }
}

test("VS Code client starts the bundled language server over stdio", async () => {
  const started = [];
  const commands = {};
  const vscode = {
    workspace: { getConfiguration: () => ({ get: (_k, d) => d }), createFileSystemWatcher: () => ({ dispose() {} }) },
    commands: { registerCommand: (id, fn) => { commands[id] = fn; return { dispose() {} }; } },
  };
  class LanguageClient { constructor(id, name, server, client) { started.push({ id, server, client }); } async start() { this.running = true; } async stop() { this.running = false; } }
  const lc = { LanguageClient, TransportKind: { stdio: 0, ipc: 1 } };
  const ext = withStubs({ vscode, "vscode-languageclient/node": lc }, () => require(join(ROOT, "clients", "vscode", "extension.js")));
  const context = { subscriptions: [], asAbsolutePath: (p) => join(ROOT, "clients", "vscode", p) };
  await ext.activate(context);
  assert.equal(started.length, 1);
  assert.deepEqual(started[0].server.run.args, ["lsp"]);
  assert.match(started[0].server.run.module, /server[\\/]bin[\\/]kintsugi\.mjs$/);
  assert.ok(commands["kintsugi.restart"]);
  await commands["kintsugi.restart"]();
  assert.equal(started.length, 2);
  const pkg = JSON.parse(readFileSync(join(ROOT, "clients", "vscode", "package.json"), "utf8"));
  assert.equal(pkg.main, "./extension.js");
  assert.equal(pkg.publisher, "sharkkyyy10");
});

test("Obsidian plugin checks the vault, shows cracks and repairs a note", async (t) => {
  const bundle = join(ROOT, "dist", "obsidian", "kintsugi", "main.js");
  if (!existsSync(bundle)) {
    try { execFileSync(process.execPath, [join(ROOT, "scripts", "build-clients.mjs"), "obsidian"], { stdio: "ignore" }); } catch { t.skip("esbuild unavailable"); return; }
  }
  const store = new Map(Object.entries(DRIFT));
  const notices = [];
  const leaves = [];
  const el = () => {
    const node = { text: "", children: [], cls: "", setText(s) { this.text = s; }, setAttr() {}, empty() { this.children = []; }, addClass(c) { this.cls += " " + c; },
      createEl(tag, o = {}) { const c = el(); c.tag = tag; c.text = o.text || ""; c.cls = o.cls || ""; this.children.push(c); return c; },
      createDiv(o = {}) { return this.createEl("div", o); }, addEventListener(ev, fn) { this.onclick = fn; } };
    return node;
  };
  let active = { path: "README.md" };
  const app = {
    vault: {
      getFiles: () => [...store.keys()].map((path) => ({ path })),
      cachedRead: async (f) => store.get(f.path), read: async (f) => store.get(f.path),
      modify: async (f, text) => { store.set(f.path, text); }, on: () => ({}),
    },
    workspace: {
      onLayoutReady: (fn) => fn(), getLeavesOfType: () => leaves, getActiveFile: () => active,
      getRightLeaf: () => { const leaf = { setViewState: async () => { leaf.view = factory(leaf); leaves.push(leaf); await leaf.view.onOpen(); } }; return leaf; },
      revealLeaf() {}, openLinkText: async () => {}, updateOptions() {},
    },
  };
  let factory = null;
  class Plugin { constructor() { this.app = app; } addStatusBarItem() { this.statusEl = el(); return this.statusEl; } registerView(_id, f) { factory = f; } addRibbonIcon() {} addCommand() {} registerEditorExtension(x) { this.ext = x; } registerEvent() {} }
  class ItemView { constructor(leaf) { this.leaf = leaf; this.contentEl = el(); } }
  class Notice { constructor(m) { notices.push(m); } }
  const obsidian = { Plugin, ItemView, Notice, editorInfoField: null };
  const cmView = { ViewPlugin: { fromClass: (c, spec) => ({ c, spec }) }, Decoration: { mark: (o) => o } };
  const cmState = { RangeSetBuilder: class { constructor() { this.r = []; } add(a, b, d) { this.r.push([a, b, d]); } finish() { return this.r; } } };
  // Obsidian loads main.js as CommonJS; do the same regardless of this repository's module type
  const cjs = join(mkdtempSync(join(tmpdir(), "kintsugi-obs-")), "main.cjs");
  copyFileSync(bundle, cjs);
  const mod = withStubs({ obsidian, "@codemirror/view": cmView, "@codemirror/state": cmState }, () => require(cjs));
  const P = mod.default || mod;
  const p = new P();
  await p.onload();
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(p.result, "vault checked on layout ready");
  assert.equal(p.result.diagnostics.length, 8);
  assert.equal(p.statusEl.text, "Kintsugi: 8 cracks");
  await p.openView();
  const items = [];
  const walk = (n) => { if (n.cls && n.cls.includes("kintsugi-item")) items.push(n); n.children.forEach(walk); };
  walk(leaves[0].view.contentEl);
  assert.equal(items.length, 8);
  const repaired = await p.repairActive();
  assert.equal(repaired, 5);
  assert.match(store.get("README.md"), /15 minutes of inactivity/);
  assert.equal(p.statusEl.text, "Kintsugi: 3 cracks");
  assert.deepEqual(mod.decorationsFor("abc def", [{ start: 4, end: 7 }, { start: 5, end: 6 }]), [[4, 7]]);
});
