import { readRepository } from "./project.mjs";

const $ = (id) => document.getElementById(id);
const say = (t) => { $("status").textContent = t; };

chrome.storage.local.get("project").then(({ project }) => { if (project) say(`Current project: ${project.repo || "files from disk"} (${project.files.length} files).`); });

$("repo-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const p = await readRepository($("repo").value, { onStep: (n, of) => say(`Read ${n} of ${of} files…`) });
    await chrome.storage.local.set({ project: p });
    say(`Ready: ${p.repo}, ${p.files.length} of ${p.total} eligible files.`);
  } catch (err) { say(String(err.message || err)); }
});

$("files").addEventListener("change", async (e) => {
  const list = [...e.target.files].filter((f) => f.size <= 200000).slice(0, 400);
  const files = await Promise.all(list.map(async (f) => ({ path: f.webkitRelativePath.split("/").slice(1).join("/") || f.name, text: await f.text() })));
  await chrome.storage.local.set({ project: { repo: null, files } });
  say(`Ready: ${files.length} files from disk.`);
});
