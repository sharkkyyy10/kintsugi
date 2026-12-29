// Service worker: a context-menu item mends the selected text against the chosen project, in the page.
// Nothing leaves the browser except requests to GitHub for the repository the user picked.
import { extractFile, mend, knownIdentifiersOf } from "../../../core/index.mjs";
import { mendHtml } from "../../../site/src/view.mjs";

const MENU = "kintsugi-mend";

async function project() {
  const { project: p } = await chrome.storage.local.get("project");
  return p && Array.isArray(p.files) ? p : null;
}

/** Mend text against the stored project. Returns { html, clean, seams, checked } or { error }. */
export async function mendText(text) {
  const p = await project();
  if (!p) return { error: "Choose a project in the Kintsugi options first." };
  const r = mend(p.files.map((f) => extractFile(f)), text, { known: knownIdentifiersOf(p.files) });
  return { html: mendHtml(text, r), clean: r.mended, seams: r.seams.length, checked: r.checked, project: p.repo || "files from disk" };
}

/** Runs in the page: a small overlay in a shadow root, so the page's styles cannot reach it. */
function overlay(view) {
  const old = document.getElementById("kintsugi-overlay");
  if (old) old.remove();
  const host = document.createElement("div");
  host.id = "kintsugi-overlay";
  const root = host.attachShadow({ mode: "open" });
  const style = "position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:520px;max-height:60vh;overflow:auto;background:#fffdf7;color:#1f1d1a;border:1px solid #c8a24a;border-radius:10px;padding:14px 16px;font:14px/1.5 system-ui,sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.18)";
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const body = view.error ? `<p>${esc(view.error)}</p>` : view.html; // view.html is built from escaped parts by mendHtml
  root.innerHTML = `<style>del{color:#8a2b2b}ins{text-decoration:none;color:#7a5a00;background:#f6e7b8;padding:0 2px;border-radius:3px}.anat{font-size:12.5px;opacity:.85}button{font:inherit;margin-right:8px}</style><div style="${style}" role="dialog" aria-label="Kintsugi"><strong>Kintsugi</strong>${view.project ? ` <span class="anat">against ${esc(view.project)}</span>` : ""}${body}<p>${view.clean ? '<button id="copy" type="button">Copy mended text</button>' : ""}<button id="close" type="button">Close</button></p></div>`;
  root.getElementById("close").addEventListener("click", () => host.remove());
  const copy = root.getElementById("copy");
  if (copy) copy.addEventListener("click", () => navigator.clipboard.writeText(view.clean).then(() => { copy.textContent = "Copied"; }, () => { copy.textContent = "Copy failed: select the text instead"; }));
  document.documentElement.appendChild(host);
  return true;
}

export async function mendInTab(tabId, text) {
  const view = await mendText(text);
  await chrome.scripting.executeScript({ target: { tabId }, func: overlay, args: [view] });
  return view;
}

chrome.runtime.onInstalled.addListener(() => {
  // updates keep the old menu item: remove it first, or create() fails on the duplicate id
  chrome.contextMenus.removeAll(() => chrome.contextMenus.create({ id: MENU, title: "Mend with Kintsugi", contexts: ["selection"] }));
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU && tab && tab.id !== undefined && info.selectionText) mendInTab(tab.id, info.selectionText).catch((err) => console.warn("Kintsugi could not mend in this tab:", String(err && err.message || err))); // chrome:// and store pages refuse scripts
});

// Test hook, used by tests/browser-extension.test.mjs: load a fixture project, then mend a tab's selection.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg && msg.type === "test:loadProject") { chrome.storage.local.set({ project: { repo: "test fixture", files: msg.files } }).then(() => reply({ ok: true }), (err) => reply({ ok: false, error: String(err && err.message || err) })); return true; }
  return false;
});
globalThis.kintsugi = { mendText, mendInTab, loadProject: (files) => chrome.storage.local.set({ project: { repo: "test fixture", files } }) };
