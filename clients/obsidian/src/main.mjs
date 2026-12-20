// Obsidian plugin: the Kintsugi engine runs in-process on the vault. Nothing leaves the device.
import { Plugin, ItemView, Notice, editorInfoField } from "obsidian";
import { ViewPlugin, Decoration } from "@codemirror/view";
import { RangeSetBuilder } from "@codemirror/state";
import { extractFile, analyze, applyFixes, classify } from "../../../core/index.mjs";

const VIEW = "kintsugi-cracks";
const MAX_FILES = 5000;

export function decorationsFor(text, diagnostics) {
  const ranges = diagnostics.filter((d) => d.end > d.start && d.end <= text.length).sort((a, b) => a.start - b.start);
  const out = [];
  let at = -1;
  for (const d of ranges) { if (d.start < at) continue; out.push([d.start, d.end]); at = d.end; }
  return out;
}

class CracksView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; }
  getViewType() { return VIEW; }
  getDisplayText() { return "Kintsugi"; }
  getIcon() { return "gem"; }
  async onOpen() { this.render(); }
  render() {
    const el = this.contentEl;
    el.empty();
    el.addClass("kintsugi-view");
    const r = this.plugin.result;
    if (!r) { el.createEl("p", { text: "Checking the vault…", cls: "kintsugi-empty" }); return; }
    if (!r.diagnostics.length) { el.createEl("p", { text: `No cracks. ${r.coverage.checked} sentences checked.`, cls: "kintsugi-empty" }); return; }
    const byPath = new Map();
    for (const d of r.diagnostics) { if (!byPath.has(d.path)) byPath.set(d.path, []); byPath.get(d.path).push(d); }
    for (const [path, list] of byPath) {
      el.createEl("h4", { text: path });
      for (const d of list) {
        const item = el.createDiv({ cls: `kintsugi-item ${d.severity}`, text: d.message });
        item.addEventListener("click", () => this.plugin.reveal(d));
      }
    }
  }
}

export default class KintsugiPlugin extends Plugin {
  async onload() {
    this.result = null;
    this.timer = null;
    this.status = this.addStatusBarItem();
    this.status.setText("Kintsugi");
    this.registerView(VIEW, (leaf) => new CracksView(leaf, this));
    this.addRibbonIcon("gem", "Show Kintsugi cracks", () => this.openView());
    this.addCommand({ id: "check-vault", name: "Check the vault", callback: () => this.check(true) });
    this.addCommand({ id: "open-cracks", name: "Show cracks", callback: () => this.openView() });
    this.addCommand({ id: "repair-note", name: "Repair the current note", callback: () => this.repairActive() });
    const plugin = this;
    this.registerEditorExtension(ViewPlugin.fromClass(class {
      constructor(view) { this.decorations = this.build(view); }
      update(u) { this.decorations = this.build(u.view); }
      build(view) {
        const b = new RangeSetBuilder();
        const info = editorInfoField ? view.state.field(editorInfoField, false) : null;
        const path = info && info.file && info.file.path;
        if (path && plugin.result) {
          const text = view.state.doc.toString();
          for (const [a, z] of decorationsFor(text, plugin.result.diagnostics.filter((d) => d.path === path))) b.add(a, z, Decoration.mark({ class: "kintsugi-crack" }));
        }
        return b.finish();
      }
    }, { decorations: (v) => v.decorations }));
    const soon = () => { clearTimeout(this.timer); this.timer = setTimeout(() => this.check(false), 400); };
    for (const ev of ["modify", "create", "delete", "rename"]) this.registerEvent(this.app.vault.on(ev, soon));
    this.app.workspace.onLayoutReady(() => this.check(false));
  }

  onunload() { clearTimeout(this.timer); }

  async check(announce) {
    const files = this.app.vault.getFiles().filter((f) => classify(f.path).type !== "skip").slice(0, MAX_FILES);
    const texts = await Promise.all(files.map(async (f) => ({ path: f.path, text: await this.app.vault.cachedRead(f) })));
    this.texts = new Map(texts.map((t) => [t.path, t.text]));
    this.result = analyze(texts.map((t) => extractFile(t)));
    const n = this.result.diagnostics.length;
    const pct = Math.round((this.result.coverage.checkable || 0) * 100);
    this.status.setText(n ? `Kintsugi: ${n} crack${n === 1 ? "" : "s"}` : "Kintsugi: no cracks");
    this.status.setAttr && this.status.setAttr("aria-label", `${pct}% of sentences with figures were checked`);
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) leaf.view.render();
    this.app.workspace.updateOptions && this.app.workspace.updateOptions();
    if (announce) new Notice(n ? `Kintsugi found ${n} crack${n === 1 ? "" : "s"}.` : "Kintsugi found no cracks.");
    return this.result;
  }

  async openView() {
    let leaf = this.app.workspace.getLeavesOfType(VIEW)[0];
    if (!leaf) { leaf = this.app.workspace.getRightLeaf(false); await leaf.setViewState({ type: VIEW, active: true }); }
    this.app.workspace.revealLeaf(leaf);
  }

  async reveal(d) {
    await this.app.workspace.openLinkText(d.path, "", false);
    const view = this.app.workspace.getActiveViewOfType ? this.app.workspace.activeLeaf && this.app.workspace.activeLeaf.view : null;
    if (view && view.editor) view.editor.setCursor({ line: d.line, ch: 0 });
  }

  async repairActive() {
    const file = this.app.workspace.getActiveFile();
    if (!file || !this.result) { new Notice("Open a note first."); return 0; }
    const fixes = this.result.diagnostics.filter((d) => d.fix && d.fix.path === file.path);
    if (!fixes.length) { new Notice("Nothing in this note can be repaired automatically."); return 0; }
    const text = await this.app.vault.read(file);
    const changed = applyFixes(fixes, new Map([[file.path, text]]));
    await this.app.vault.modify(file, changed.get(file.path));
    new Notice(`Repaired ${fixes.length} sentence${fixes.length === 1 ? "" : "s"}.`);
    await this.check(false);
    return fixes.length;
  }
}
