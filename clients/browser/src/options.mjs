import { readRepository } from "./project.mjs";

const $ = (id) => document.getElementById(id);
const say = (t) => { $("status").textContent = t; };

chrome.storage.local.get("project").then(({ project }) => { if (project && Array.isArray(project.files)) say(`Current project: ${project.repo || "files from disk"} (${project.files.length} files).`); }, (err) => say(String(err.message || err)));

$("repo-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const { project: previous } = await chrome.storage.local.get("project");
    const p = await readRepository($("repo").value, { previous, onStep: (n, of) => say(`Read ${n} of ${of} files…`) });
    await chrome.storage.local.set({ project: p });
    say(`Ready: ${p.repo}, ${p.files.length} of ${p.total} eligible files.`);
  } catch (err) { say(String(err.message || err)); }
});

$("files").addEventListener("change", async (e) => {
  try {
    const list = [...e.target.files].filter((f) => f.size <= 200000).slice(0, 400);
    const files = await Promise.all(list.map(async (f) => ({ path: f.webkitRelativePath.split("/").slice(1).join("/") || f.name, text: await f.text() })));
    await chrome.storage.local.set({ project: { repo: null, files } });
    say(`Ready: ${files.length} files from disk.`);
  } catch (err) { say(`Could not keep these files: ${String(err.message || err)}`); } // e.g. the storage quota
});
