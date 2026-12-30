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
  return result.diagnostics.map((d, i) => `<li class="${esc(d.severity)}"><button class="loc" type="button" data-i="${i}">${esc(d.path)}:${d.line + 1}</button> ${esc(d.message)}${d.pWrong != null ? ` <span class="odds" title="A score from every source, weighted by how often that kind of source is right. Not yet shown to be a calibrated probability: see “The odds” below.">wrong-score ${esc(pctOdds(d.pWrong))}</span>` : ""}${d.fix ? `<span class="fix">Repair: “${esc(d.fix.newText)}”</span>` : ""}</li>`).join("");
}

export function benchTable(data) {
  const rows = data.results.filter((r) => r.quantitative > 0);
  const head = `<thead><tr><th>Repository</th><th class="num">Values read</th><th class="num">Sentences checked</th><th class="num">Cracks</th><th class="num">Raw-number checker would flag</th></tr></thead>`;
  const body = rows.map((r) => `<tr><td>${esc(r.repo)}</td><td class="num">${r.facts}</td><td class="num">${r.checked} of ${r.quantitative}</td><td class="num">${r.flags}</td><td class="num">${r.baselineHeadFlags}</td></tr>`).join("");
  return head + `<tbody>${body}</tbody>`;
}

export function benchLede(data) {
  const t = data.totals;
  const prec = t.precision === null ? "no labelled cracks yet" : `${t.tp} of ${t.tp + t.fp} cracks were real when checked against the cited files, on repositories used while the rules were written`;
  return `${t.repos} open-source projects. ${prec}. A raw-number checker would have raised ${t.baselineHeadFlags} alarms on the same docs. Kintsugi checked ${t.checked} of ${t.quantitative} sentences with figures; the other ${t.quantitative - t.checked} it could not pin to a value, and leaves alone.`;
}

/**
 * Truth half-life: the pooled Kaplan–Meier curve of prose claims as an SVG step line.
 * curve: [{t (days), s}] from totals.halfLife.curve. Returns "" when there is nothing to draw.
 */
export function survivalSvg(hl, { width = 640, height = 200, pad = 32 } = {}) {
  const pts = (hl && hl.curve) || [];
  if (!pts.length) return "";
  const tMax = Math.max(hl.maxFollowUpDays || 0, ...pts.map((p) => p.t), 1);
  const sMin = Math.min(0.9, ...pts.map((p) => p.s)); // the curve stays near 1; zoom in, but never above 0.9
  const x = (t) => (pad + (t / tMax) * (width - 2 * pad)).toFixed(1);
  const y = (s) => (pad / 2 + ((1 - s) / (1 - sMin)) * (height - 1.5 * pad)).toFixed(1);
  let d = `M${x(0)},${y(1)}`, prev = 1;
  for (const p of [...pts].sort((a, b) => a.t - b.t)) { d += ` H${x(p.t)} V${y(p.s)}`; prev = p.s; }
  d += ` H${x(tMax)}`;
  const years = Math.floor(tMax / 365);
  const ticks = Array.from({ length: years + 1 }, (_, k) => `<text x="${x(k * 365)}" y="${height - 6}" text-anchor="middle">${k}y</text>`).join("");
  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Share of prose claims still true, by age"><path class="km" d="${d}" fill="none"/><text x="${pad}" y="${pad / 2 - 2}">100%</text><text x="${pad}" y="${height - 1.5 * pad + pad / 2 + 12}">${Math.round(sMin * 100)}%</text>${ticks}</svg>`;
}

/** The sentence under the curve: claims, deaths, the band at a year, and the median or that it was not reached. */
export function survivalLede(hl) {
  if (!hl || !hl.claims) return "No prose claims could be followed through history yet.";
  if (hl.claims < 100) return `Only ${hl.claims} prose claims could be followed through history; the study needs more history before it says anything.`;
  const pct = (v) => `${Math.round(v * 1000) / 10}%`;
  const band = hl.ci365 ? ` (95% band ${pct(hl.ci365.lo)}–${pct(hl.ci365.hi)})` : "";
  const median = hl.medianDays === null ? `The median was not reached within ${hl.maxFollowUpDays} days` : `Half of the claims had gone false by day ${Math.round(hl.medianDays)}`;
  return `${hl.claims} prose claims followed through history; ${hl.deaths} turned false while their own text stayed the same. After a year, ${pct(hl.s365)} were still true${band}. ${median}.`;
}

const LETTERS = "ABCDEFGH";
/** "model A (8B parameters)": the site never names a model, only its letter and size. */
export const modelLabel = (i, sizes, name) => `model ${LETTERS[i] || i + 1}${sizes && sizes[name] ? ` (${sizes[name]} parameters)` : ""}`;

/** Raw versus healed accuracy, and the anatomy of the wrong answers, per model. */
export function modelsTable(data, sizes = {}) {
  const pct = (x) => (x == null ? "n/a" : `${Math.round(x * 1000) / 10}%`);
  const head = `<thead><tr><th>Model</th><th class="num">Questions</th><th class="num">Right, raw</th><th class="num">Right, healed</th><th class="num">Fossils</th><th class="num">Confusions</th><th class="num">Fabrications</th></tr></thead>`;
  const body = (data.models || []).map((m, i) => `<tr><td>${esc(modelLabel(i, sizes, m.name))}</td><td class="num">${m.asked}</td><td class="num">${pct(m.rawAccuracy)}</td><td class="num">${pct(m.healedAccuracy)}</td><td class="num">${m.fossil}</td><td class="num">${m.confusion}</td><td class="num">${m.fabrication}</td></tr>`).join("");
  return head + `<tbody>${body}</tbody>`;
}

/** What models expect: the five names most often invented, and the five values most often wrong the same way. */
export function expectHtml(data) {
  const ph = (data.phantoms || []).slice(0, 5).map((p) => `<li><code>${esc(p.name)}</code> <span class="n">${p.models} model${p.models === 1 ? "" : "s"}, ${p.mentions} mention${p.mentions === 1 ? "" : "s"}</span></li>`).join("");
  const debt = (data.debt || []).filter((d) => d.wrong > 0).slice(0, 5).map((d) => `<li><code>${esc(d.name || d.qkey)}</code> <span class="n">${d.wrong} of ${d.total} answers wrong${d.consensusValue ? `, ${Math.round(d.consensus * 100)}% of them saying ${esc(d.consensusValue)}` : ""}</span></li>`).join("");
  return `<h3>Names models invent</h3>${ph ? `<ol>${ph}</ol>` : "<p>None in this run.</p>"}<h3>Values models get wrong the same way</h3>${debt ? `<ol>${debt}</ol>` : "<p>None in this run.</p>"}`;
}

/** Kill tests with their outcome, exactly as recorded in bench/killtests.json. */
export function killTestsHtml(data) {
  const word = { pass: "passed", negative: "negative result" };
  const items = ((data && data.tests) || []).map((t) => `<li class="kt ${t.outcome === "pass" ? "pass" : "neg"}"><strong>${esc(t.name)}</strong> <span class="n">${esc(t.phase)} · ${esc(word[t.outcome] || t.outcome || "no outcome recorded")}</span><br>${esc(t.measured)}</li>`).join("");
  return items ? `<ul class="kts">${items}</ul>` : "";
}

/** "The odds": competing risks, memory re-checks and calibration, from committed result files only. */
export function oddsHtml({ bench, memory, calibration }) {
  const pct = (x, d = 1) => (x == null ? "n/a" : `${(x * 100).toFixed(d)}%`);
  const parts = [];
  const cr = bench && bench.totals && bench.totals.competingRisks;
  if (cr && cr.at && cr.at["730"]) parts.push(`<p>Docs rot slower than naive survival analysis says. Of ${bench.totals.halfLife ? bench.totals.halfLife.claims : "the"} prose claims with a code value behind them, ${cr.edits} were edited before anything else happened. Counting editing as a competing way out, ${pct(cr.at["365"].drift)} went false within a year and ${pct(cr.at["730"].drift)} within two; naive 1 − Kaplan–Meier says ${pct(cr.at["365"].naiveDrift)} and ${pct(cr.at["730"].naiveDrift)}.</p>`);
  if (memory && memory.budgets) {
    const rows = Object.entries(memory.budgets).map(([b, t]) => `<tr><td>${pct(Number(b), 0)}</td><td class="num">${t.world}</td><td class="num">${t.decay}</td><td class="num">${t.ttl}</td><td class="num">${t.bayes}</td><td class="num">${t.oracle}</td></tr>`).join("");
    parts.push(`<p>Which memories to re-check, on ${Object.values(memory.budgets)[0].asks} replayed lookups: stale facts served at each re-check budget.</p><div class="tablewrap"><table><thead><tr><th>Budget</th><th class="num">World-speed</th><th class="num">Age decay</th><th class="num">Fixed TTL</th><th class="num">Posterior</th><th class="num">Oracle floor</th></tr></thead><tbody>${rows}</tbody></table></div>`);
  }
  if (calibration && calibration.n) {
    const bins = (calibration.table || []).map((b) => `<li>scores ${pct(b.lo, 0)}–${pct(b.hi, 0)}: ${b.n} cracks, average score ${pct(b.meanP, 0)}, ${pct(b.observed, 0)} real</li>`).join("");
    parts.push(`<p>The wrong-score is the exact posterior under its model. On the ${calibration.n} labelled cracks that carry one, it averaged ${pct(calibration.meanP)} while ${pct(calibration.precision)} were real (Brier ${calibration.brier.toFixed(3)}). That is too few to call it a calibrated probability, so it is shown as a score.</p>${bins ? `<ul>${bins}</ul>` : ""}`);
  }
  return parts.join("");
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
