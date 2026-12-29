import { extractFile, analyze, applyFixes, classify, mend, knownIdentifiersOf } from "./core/index.mjs";
import { DEMO } from "./demo.mjs";
import { seams, summary, crackItems, benchTable, benchLede, esc, mendHtml, survivalSvg, survivalLede, modelsTable, expectHtml, killTestsHtml, oddsHtml } from "./view.mjs";

const $ = (id) => document.getElementById(id);
let files = new Map(Object.entries(DEMO));
let current = "README.md";
let result = null;

function run() {
  result = analyze([...files].map(([path, text]) => extractFile({ path, text })));
  renderFiles();
  $("summary").innerHTML = summary(result);
  $("cracks").innerHTML = crackItems(result);
  $("repair").disabled = !result.diagnostics.some((d) => d.fix);
  paint();
}

function renderFiles() {
  const counts = new Map();
  for (const d of result.diagnostics) counts.set(d.path, (counts.get(d.path) || 0) + 1);
  $("files").innerHTML = [...files.keys()].map((p) => `<li><button type="button" data-path="${esc(p)}" aria-current="${p === current}">${esc(p)}${counts.get(p) ? `<span class="n">${counts.get(p)}</span>` : ""}</button></li>`).join("");
}

function paint() {
  const text = files.get(current);
  if ($("text").value !== text) $("text").value = text;
  $("mirror").innerHTML = seams(text, result.diagnostics.filter((d) => d.path === current));
}

function open(path, offset) {
  current = path;
  renderFiles();
  paint();
  if (offset !== undefined) { const t = $("text"); t.focus(); t.setSelectionRange(offset, offset); }
}

let timer;
$("text").addEventListener("input", (e) => { files.set(current, e.target.value); clearTimeout(timer); timer = setTimeout(run, 150); $("mirror").textContent = e.target.value + "\n"; });
$("text").addEventListener("scroll", (e) => { $("mirror").scrollTop = e.target.scrollTop; });
$("files").addEventListener("click", (e) => { const b = e.target.closest("button[data-path]"); if (b) open(b.dataset.path); });
$("cracks").addEventListener("click", (e) => { const b = e.target.closest("button.loc"); if (b) { const d = result.diagnostics[Number(b.dataset.i)]; open(d.path, d.start); } });
$("repair").addEventListener("click", () => { for (const [p, t] of applyFixes(result.diagnostics, files)) files.set(p, t); run(); });
$("reset").addEventListener("click", () => { files = new Map(Object.entries(DEMO)); run(); });

// ---- mend an AI answer against the project in the editor
$("mend").addEventListener("click", () => {
  const list = [...files].map(([path, text]) => ({ path, text }));
  const r = mend(list.map((f) => extractFile(f)), $("answer").value, { known: knownIdentifiersOf(list) });
  $("mended").innerHTML = mendHtml($("answer").value, r);
});

// ---- public repositories, read straight from GitHub into this page
async function fromGitHub(repo, onStep) {
  const api = `https://api.github.com/repos/${repo}`;
  const meta = await fetch(api).then((r) => { if (!r.ok) throw new Error(r.status === 404 ? "That repository was not found or is private." : r.status === 403 ? "GitHub's hourly limit for anonymous requests is used up. Try again later." : `GitHub answered ${r.status}.`); return r.json(); });
  const branch = meta.default_branch;
  const tree = await fetch(`${api}/git/trees/${encodeURIComponent(branch)}?recursive=1`).then((r) => r.json());
  const wanted = (tree.tree || []).filter((t) => t.type === "blob" && t.size <= 200000 && classify(t.path).type !== "skip");
  const rank = (p) => { const c = classify(p).type; return c === "markdown" || c === "rst" ? 0 : c === "manifest" ? 1 : c === "code" ? 3 : 2; };
  wanted.sort((a, b) => rank(a.path) - rank(b.path) || a.path.length - b.path.length);
  const pick = wanted.slice(0, 200);
  const out = [];
  let done = 0;
  const queue = [...pick];
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) {
      const t = queue.shift();
      const res = await fetch(`https://raw.githubusercontent.com/${repo}/${encodeURIComponent(branch)}/${t.path.split("/").map(encodeURIComponent).join("/")}`);
      if (res.ok) out.push({ path: t.path, text: await res.text() });
      onStep(++done, pick.length);
    }
  }));
  return { files: out, total: wanted.length, branch };
}

$("repo-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const repo = $("repo").value.trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
  const out = $("repo-out");
  out.innerHTML = `<p>Reading ${esc(repo)}…</p>`;
  try {
    const got = await fromGitHub(repo, (n, of) => { out.innerHTML = `<p>Read ${n} of ${of} files…</p>`; });
    const r = analyze(got.files.map((f) => extractFile(f)));
    const items = r.diagnostics.map((d) => `<li><a href="https://github.com/${esc(repo)}/blob/${esc(got.branch)}/${esc(d.path)}#L${d.line + 1}">${esc(d.path)}:${d.line + 1}</a> ${esc(d.message)}</li>`).join("");
    out.innerHTML = `<p>${summary(r)}${got.total > got.files.length ? ` Read ${got.files.length} of ${got.total} eligible files; run the command-line tool for the full picture and its history.` : ""}</p>${items ? `<ol>${items}</ol>` : ""}`;
  } catch (err) {
    out.innerHTML = `<p class="err">${esc(err.message || err)}</p>`;
  }
});

// ---- benchmark
fetch("/data/bench.json").then((r) => (r.ok ? r.json() : null)).then((data) => {
  if (!data) { $("bench-lede").textContent = "The benchmark has not been published yet."; return; }
  $("bench-lede").textContent = benchLede(data);
  $("bench").innerHTML = benchTable(data);
  const hl = data.totals && data.totals.halfLife;
  $("halflife-lede").textContent = survivalLede(hl);
  $("halflife").innerHTML = survivalSvg(hl);
}).catch(() => { $("bench-lede").textContent = "The benchmark could not be loaded."; });

// ---- model benchmark (published from P10 on)
fetch("/data/models.json").then((r) => (r.ok ? r.json() : null)).then((data) => {
  if (!data) return;
  $("models-sec").hidden = false;
  $("models").innerHTML = modelsTable(data, data.sizes);
  $("expect").innerHTML = expectHtml(data);
}).catch(() => {});
Promise.all(["bench", "memory", "calibration"].map((n) => fetch(`/data/${n}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null)))
  .then(([bench, memory, calibration]) => { $("odds").innerHTML = oddsHtml({ bench, memory, calibration }) || "<p>Not published yet.</p>"; });
fetch("/data/killtests.json").then((r) => (r.ok ? r.json() : null)).then((data) => { if (data) $("killtests").innerHTML = killTestsHtml(data); }).catch(() => {});

run();
