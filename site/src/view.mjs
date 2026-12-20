// Pure renderers for the page (tested in Node).
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export { esc };

/** Text with gold seams under the ranges that are false. */
function pctOdds(p) {
  if (p >= 0.9995) return ">99.9%";
  if (p <= 0.0005) return "<0.1%";
  const v = p * 100;
  return `${v >= 99 || v < 1 ? v.toFixed(1) : Math.round(v)}%`;
}

export function seams(text, diagnostics) {
  const spans = diagnostics.filter((d) => d.start !== undefined && d.end > d.start).map((d) => [d.start, d.end]).sort((a, b) => a[0] - b[0]);
  let out = "", at = 0;
  for (const [a, b] of spans) {
    if (a < at) continue;
    out += esc(text.slice(at, a)) + `<mark class="crack">${esc(text.slice(a, b))}</mark>`;
    at = b;
  }
  return out + esc(text.slice(at)) + "\n";
}

export function summary(result) {
  const n = result.diagnostics.length;
  const cv = result.coverage;
  const pct = Math.round((cv.checkable || 0) * 100);
  if (!n) return `<strong>No cracks.</strong> ${cv.checked} sentence${cv.checked === 1 ? "" : "s"} checked against ${cv.facts} values from code and config.`;
  return `<strong>${n} crack${n === 1 ? "" : "s"}</strong> in ${cv.checked} checked sentence${cv.checked === 1 ? "" : "s"} (${pct}% of the sentences with figures).`;
}

export function crackItems(result) {
  return result.diagnostics.map((d, i) => `<li class="${esc(d.severity)}"><button class="loc" type="button" data-i="${i}">${esc(d.path)}:${d.line + 1}</button> ${esc(d.message)}${d.pWrong != null ? ` <span class="odds" title="Exact posterior from every source, weighted by how often that kind of source is right">P(wrong) ${esc(pctOdds(d.pWrong))}</span>` : ""}${d.fix ? `<span class="fix">Repair: “${esc(d.fix.newText)}”</span>` : ""}</li>`).join("");
}

export function benchTable(data) {
  const rows = data.results.filter((r) => r.quantitative > 0);
  const head = `<thead><tr><th>Repository</th><th class="num">Values read</th><th class="num">Sentences checked</th><th class="num">Cracks</th><th class="num">Raw-number checker would flag</th></tr></thead>`;
  const body = rows.map((r) => `<tr><td>${esc(r.repo)}</td><td class="num">${r.facts}</td><td class="num">${r.checked} of ${r.quantitative}</td><td class="num">${r.flags}</td><td class="num">${r.baselineHeadFlags}</td></tr>`).join("");
  return head + `<tbody>${body}</tbody>`;
}

export function benchLede(data) {
  const t = data.totals;
  const prec = t.precision === null ? "no labelled cracks yet" : `${t.tp} of ${t.tp + t.fp} cracks were real when checked by hand`;
  return `${t.repos} open-source projects. ${prec}. A raw-number checker would have raised ${t.baselineHeadFlags} alarms on the same docs. Kintsugi checked ${t.checked} of ${t.quantitative} sentences with figures; the other ${t.quantitative - t.checked} it could not pin to a value, and leaves alone.`;
}

const ANATOMY = { fossil: "was true earlier", confusion: "belongs to another setting", fabrication: "was never true here", contradicted: "contradicts the project" };

/** A mended answer as HTML: struck original, gold repair, and where each truth came from. */
export function mendHtml(text, result) {
  const seams = result.seams.filter((s) => s.truth !== null).sort((a, b) => a.start - b.start);
  let html = "", at = 0;
  for (const s of seams) {
    if (s.start < at) continue;
    html += esc(text.slice(at, s.start)) + `<del>${esc(s.said)}</del> <ins>${esc(s.truth)}</ins>`;
    at = s.end;
  }
  html += esc(text.slice(at));
  const notes = result.seams.map((s) => {
    const ev = s.evidence[0];
    const why = s.anatomy.type === "confusion" ? `${ANATOMY.confusion} (${esc(s.anatomy.with)})` : ANATOMY[s.anatomy.type] || "";
    return `<li><strong>${esc(s.quantity || "value")}</strong> is ${esc(s.truth ?? "different")}${ev ? `, from ${esc(ev.path)}:${ev.line}` : ""}. The answer's figure ${why}.</li>`;
  });
  const ph = result.phantoms.length ? `<p class="anat phantom">Names that exist nowhere in the project: ${result.phantoms.map((p) => `<code>${esc(p.name)}</code>`).join(", ")}.</p>` : "";
  const head = result.seams.length ? `${result.seams.length} crack${result.seams.length === 1 ? "" : "s"} mended in ${result.checked} checked claim${result.checked === 1 ? "" : "s"}.` : result.checked ? `Nothing to mend: ${result.checked} claim${result.checked === 1 ? "" : "s"} checked and true.` : "Nothing in this answer could be checked against the project.";
  return `<p>${html}</p><p class="anat">${head}</p>${notes.length ? `<ul class="anat">${notes.join("")}</ul>` : ""}${ph}`;
}
