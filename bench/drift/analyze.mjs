#!/usr/bin/env node
// Value drift in documentation: the analysis over stored timelines (see bench/export-events.mjs).
//
// usage: node bench/drift/analyze.mjs name=<events-dir> [name=<events-dir> …] [--out file.json] [--sheets dir] [--labels events.csv with the agreed column filled in] [--resamples 1000]
import { readdirSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadTimeline } from "../export-events.mjs";
import { lives, afterDrift, documentDisputes } from "../../node/follow.mjs";
import { parseCsv } from "./kappa.mjs";

/** Aalen–Johansen incidence of drift at each horizon, in one sorted pass. subjects: [{days, cause}]; only "drift" and "edit" are events. */
export function incidence(subjects, horizons) {
  const s = subjects.slice().sort((a, b) => a.days - b.days);
  let surv = 1, drift = 0, i = 0, h = 0;
  const out = [];
  while (i < s.length) {
    const t = s[i].days, atRisk = s.length - i;
    while (h < horizons.length && horizons[h] < t) { out.push(drift); h++; }
    let d = 0, e = 0;
    for (; i < s.length && s[i].days === t; i++) { if (s[i].cause === "drift") d++; else if (s[i].cause === "edit") e++; }
    drift += surv * d / atRisk;
    surv *= 1 - (d + e) / atRisk;
  }
  while (out.length < horizons.length) out.push(drift);
  return out;
}

/** A small repeatable generator, so the intervals reproduce. */
export function seeded(a) { return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Incidence with 95% intervals from resampling whole repositories. */
export function clustered(L, horizons, resamples, seed = 1) {
  const by = new Map();
  for (const l of L) (by.get(l.repo) || by.set(l.repo, []).get(l.repo)).push(l);
  const repos = [...by.values()], rnd = seeded(seed), point = incidence(L, horizons), draws = horizons.map(() => []);
  for (let k = 0; k < resamples; k++) incidence(Array.from(repos, () => repos[Math.floor(rnd() * repos.length)]).flat(), horizons).forEach((v, j) => draws[j].push(v));
  if (!L.some((l) => l.cause === "drift")) return Object.fromEntries(horizons.map((h) => [h, { drift: 0, lo: null, hi: null }])); // resampling zero events says nothing about how rare they are
  return Object.fromEntries(horizons.map((h, j) => { const d = draws[j].sort((a, b) => a - b), q = (p) => d[Math.min(d.length - 1, Math.floor(p * d.length))] ?? null; return [h, { drift: point[j], lo: q(0.025), hi: q(0.975) }]; }));
}

export const typeOf = (l) => (l.qkey?.startsWith("runtime.") ? "runtime version" : l.kind === "time" ? "timeout or duration" : /\b(?:max(?:imum)?|min(?:imum)?|limit(?:ed|s)?|at most|at least|up to|no more than)\b/i.test(l.sentence) ? "limit" : /\bdefaults?\b/i.test(l.sentence) ? "default" : "other value");
export const placeOf = (l) => (/(?:^|\/)(?:docs?|documentation|website|site|guides?|wiki|content|handbook|manual)\//i.test(l.path) ? "separate docs folder" : "beside the code");
/** One change that hits many sentences about one quantity is one burst. */
export const oneEach = (L) => { const seen = new Set(); return L.filter((l) => l.cause !== "drift" || !seen.has(burstOf(l)) && seen.add(burstOf(l))); };
export const burstOf = (l) => [l.repo, l.sha, l.qkey].join(" ");

export function collect(name, dir) {
  const out = { lives: [], disputes: { whileCodeAgreed: 0, onlyDocs: 0 }, repairs: { all: 0, bound: 0, flaggedBefore: 0 }, repos: 0, prose: 0, words: 0 };
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json.gz")).sort()) {
    const tl = loadTimeline(join(dir, f)), L = lives(tl), d = documentDisputes(tl, L);
    out.repos++; out.prose += tl.prose;
    for (const k in out.disputes) out.disputes[k] += d[k];
    for (const k in out.repairs) out.repairs[k] += tl.repairs[k];
    for (const l of L) {
      if (l.kind === "enum") { out.words++; continue; } // a text value is no number
      const r = { ...l, set: name, repo: tl.repo };
      if (l.cause === "drift") { const c = tl.commits[l.to], a = afterDrift(tl, l), fix = a.at === null ? null : tl.commits[a.at]; Object.assign(r, { sha: c.sha, date: new Date(c.landed).toISOString().slice(0, 10), by: c.author, subject: c.subject, end: a.end, wrongDays: a.days, fixSha: fix?.sha || null, sameAuthor: fix ? fix.author === c.author : null }); }
      if (l.cause === null) Object.assign(r, { fromSha: tl.commits[Math.max(0, l.from)]?.sha, sha: tl.head });
      out.lives.push(r);
    }
  }
  return out;
}

const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
/** Median time to an end when some have not ended: Kaplan–Meier. */
export function medianWait(rows) { const s = rows.slice().sort((a, b) => a.days - b.days); let p = 1; for (let i = 0; i < s.length; i++) { if (s[i].ended) p *= 1 - 1 / (s.length - i); if (p <= 0.5) return s[i].days; } return null; }

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), flag = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
  const sets = args.filter((a, i) => a.includes("=") && !args[i - 1]?.startsWith("--")).map((a) => a.split("=")), H = [90, 365, 730], B = Number(flag("resamples", 1000));
  const owners = new Map(["corpus.txt", "drift/fresh.lock"].flatMap((f) => { try { return readFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), "utf8").split("\n").map((l) => l.split(/\s+/)[0]).filter((x) => x.includes("/")).map((x) => [x.split("/")[1], x]); } catch { return []; } }));
  const S = sets.map(([n, d]) => ({ name: n, ...collect(n, d) })), idOf = (l) => [l.repo, l.sha.slice(0, 10), l.path, l.line + 1, l.raw, l.after?.key || l.qkey].join("|");
  let all = S.flatMap((s) => s.lives);
  const labels = flag("labels", null) ? new Map(parseCsv(readFileSync(flag("labels"), "utf8")).map((r) => [r.key, r.agreed.trim().toLowerCase()])) : null;
  const drifts = all.filter((l) => l.cause === "drift"), count = (L, f) => L.reduce((m, l) => { const k = f(l); m[k] = (m[k] || 0) + 1; return m; }, {});
  const report = { sets: S.map(({ name, repos, prose, words, disputes, repairs, lives: L }) => ({ name, repos, prose, textValuesLeftOut: words, reposWithClaims: new Set(L.map((l) => l.repo)).size, claims: L.length, outcomes: count(L, (l) => l.cause || "still true"), bursts: new Set(L.filter((l) => l.cause === "drift").map(burstOf)).size, reposWithDrift: new Set(L.filter((l) => l.cause === "drift").map((l) => l.repo)).size, disputes, repairs })) };
  if (labels) {
    report.labels = Object.fromEntries(S.map((s) => { const d = s.lives.filter((l) => l.cause === "drift").map((l) => labels.get(idOf(l))).filter(Boolean); return [s.name, { labelled: d.length, ...count(d.map((x) => ({ x })), (y) => y.x) }]; }));
    all = all.map((l) => (l.cause === "drift" && labels.get(idOf(l)) !== "true drift" ? { ...l, cause: "not confirmed" } : l)); // a refuted event is censored where it stood
  }
  const D = all.filter((l) => l.cause === "drift"), est = (L) => ({ claims: L.length, drifts: L.filter((l) => l.cause === "drift").length, repos: new Set(L.map((l) => l.repo)).size, at: clustered(L, H, B) });
  const group = (f) => Object.fromEntries([...new Set(all.map(f))].sort().map((k) => [k, est(all.filter((l) => f(l) === k))]));
  report.incidence = { all: est(all), oneEventPerBurst: est(oneEach(all)), ...Object.fromEntries(S.map((s) => [`only ${s.name}`, est(all.filter((l) => l.set === s.name))])), byType: group(typeOf), byPlace: group(placeOf), byLink: group((l) => l.link) };
  const top = Object.entries(count(D, (l) => l.repo)).sort((a, b) => b[1] - a[1]); report.largestSources = top.slice(0, 5);
  if (top.length) report.incidence.withoutLargest = { left: top[0][0], ...est(all.filter((l) => l.repo !== top[0][0])) };
  if (S.some((s) => s.lives.some((l) => l.repo === "rsc-harness"))) report.incidence.withoutRscHarness = est(all.filter((l) => l.repo !== "rsc-harness"));
  const fixed = D.filter((l) => l.end === "corrected");
  report.repair = { drifts: D.length, ends: count(D, (l) => l.end), medianDaysUntilCorrected: median(fixed.map((l) => l.wrongDays)), medianDaysWrong: medianWait(D.map((l) => ({ days: l.wrongDays, ended: l.end !== "still wrong" }))), correctedBySameAuthor: fixed.filter((l) => l.sameAuthor).length, corrected: fixed.length };
  if (flag("out", null)) writeFileSync(flag("out"), JSON.stringify(report, null, 2) + "\n");
  if (flag("sheets", null)) {
    const dir = flag("sheets"), url = (l) => `https://github.com/${owners.get(l.repo) || `OWNER/${l.repo}`}`;
    const cell = (v) => { let s = String(v ?? "").replace(/\s+/g, " ").trim(); if (/^[=+\-@]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; }; // a leading = + - @ would run as a formula
    const csv = (cols, rows) => "\ufeff" + [cols.map((c) => c[0]).join(","), ...rows.map((r, i) => cols.map((c) => cell(c[1](r, i))).join(","))].join("\n") + "\n";
    const shuffle = (a, r) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }, none = () => "";
    const raters = [["rater_1", none], ["rater_2", none], ["agreed", none], ["reason", none]], n = ["id", (l, i) => i + 1], at = (a) => `${a.key}=${a.show}@${a.path}:${a.line + 1}`;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "events.csv"), csv([n, ["repo", (l) => l.repo], ["commit", (l) => l.sha], ["date", (l) => l.date], ["path", (l) => l.path], ["line", (l) => l.line + 1], ["quantity", (l) => l.qkey], ["sentence", (l) => l.sentence], ["code_before", (l) => at(l.before)], ["code_after", (l) => at(l.after)], ["days_true", (l) => l.days.toFixed(1)], ["code_backed", () => "yes"], ["burst_id", (l) => `${l.repo}:${l.sha.slice(0, 8)}:${l.qkey}`], ...raters, ["sample", (l) => l.set], ["commit_subject", (l) => l.subject], ["commit_url", (l) => `${url(l)}/commit/${l.sha}`], ["doc_url", (l) => `${url(l)}/blob/${l.sha}/${encodeURI(l.path)}?plain=1#L${l.line + 1}`], ["key", idOf]], shuffle(drifts.slice(), seeded(7))));
    const stayed = shuffle(S.flatMap((s) => s.lives).filter((l) => l.cause === null && l.days >= 90), seeded(11)).slice(0, 200);
    writeFileSync(join(dir, "stayed-true.csv"), csv([n, ["repo", (l) => l.repo], ["path", (l) => l.path], ["line", (l) => l.line + 1], ["quantity", (l) => l.qkey], ["sentence", (l) => l.sentence], ["days_followed", (l) => Math.round(l.days)], ["from_commit", (l) => l.fromSha], ["to_commit", (l) => l.sha], ...raters, ["history_url", (l) => `${url(l)}/commits/${l.sha}/${encodeURI(l.path)}`]], stayed));
  }
  console.log(JSON.stringify(report, null, 1));
}
