// The knower ledger: every model, agent, memory and document knows the project "as of" some moment.
// Drift is the gap between that moment and now. Pure functions.
//
//   effectiveDate  when a model's picture of the project was taken, measured from its own answers:
//                  each answer is true during some intervals of the project's history; the moment
//                  that agrees with the most answers is a maximum-weight stabbing point (exact, one sweep).
//   agentDelta     what changed since an agent last read the files it relies on (by git blob).
//   memoryTrust    how much to trust a stored fact now: certain when its source is unchanged,
//                  dead when the source disagrees, otherwise the measured survival of its kind of fact.

import { maxStab, overlaps } from "./solve.mjs";
import { show } from "./engine.mjs";

const DAY = 86400000;

function matches(v, c) {
  if (c.kind === "enum" || v.kind === "enum") return v.kind === c.kind && String(v.value).toLowerCase() === String(c.value).toLowerCase();
  if (v.kind !== c.kind || v.lo === null) return false;
  return overlaps({ lo: v.lo, hi: v.hi }, { lo: c.claimLo ?? c.lo, hi: c.claimHi ?? c.hi });
}

/**
 * answers: claims (bound, from mend/analyze) a model made about the project.
 * history: Map(qkey → intervals) from factHistory(). now: ms.
 * Returns { time, from, to, explained, considered, fossils, current, never } or null when nothing is datable.
 */
export function effectiveDate(answers, history, now = Date.now()) {
  const items = [];
  const groups = new Map();
  let considered = 0, never = 0, current = 0;
  answers.forEach((c, i) => {
    const list = c.qkey ? history.get(c.qkey) : null;
    if (!list || !list.length) return;
    considered++;
    let any = false;
    for (const e of list) {
      if (!e.values.some((v) => matches(v, c))) continue;
      any = true;
      if (e.toTime === null) current++;
      items.push({ lo: e.fromTime, hi: e.toTime === null ? now : e.toTime, weight: 1, group: i });
    }
    if (!any) never++;
    groups.set(i, any);
  });
  if (!items.length) return null;
  const best = maxStab(items);
  const explained = new Set([...best.members].map((k) => items[k].group)).size;
  const from = best.lo, to = Math.min(best.hi, now);
  const support = dateSupport(answers, history, now);
  return { time: Math.round((from + to) / 2), from, to, explained, considered, never, current, fossils: considered - never - current, support };
}

/**
 * How sure are we of the knowledge date? A likelihood support interval.
 *
 * Model: with snapshot time t, answer i states the value its quantity had at t with probability q,
 * and otherwise picks one of the m_i + 1 values that quantity has ever had (or another one),
 * uniformly: P(answer | t, q) = q·[matches at t] + (1 − q)/(m_i + 1). q is profiled out
 * (maximised for each t), so ℓ(t) is exact and piecewise constant between history change points.
 * The support interval holds every t with ℓ(t) ≥ ℓ_max − 1.92 (relative likelihood ≥ 14.7%,
 * the χ²₁ 95% cut; t is a change point, so read it as a likelihood interval, not a coverage promise).
 * Returns { from, to, best, q, segments: [{from, to, rel}] } or null.
 */
export function dateSupport(answers, history, now = Date.now()) {
  const rows = [];
  const cuts = new Set();
  for (const c of answers) {
    const list = c.qkey ? history.get(c.qkey) : null;
    if (!list || !list.length) continue;
    const spans = list.filter((e) => e.values.some((v) => matches(v, c))).map((e) => [e.fromTime, e.toTime === null ? now : e.toTime]);
    const m = new Set(list.map((e) => e.values.map((v) => `${v.lo}|${v.hi}|${v.value}`).join(";"))).size;
    rows.push({ spans, g: 1 / (m + 1) });
    for (const e of list) { cuts.add(e.fromTime); if (e.toTime !== null) cuts.add(e.toTime); }
  }
  if (!rows.length) return null;
  const xs = [...cuts].filter((x) => x <= now).sort((a, b) => a - b);
  xs.push(now);
  const segs = [];
  for (let k = 0; k < xs.length - 1; k++) {
    if (xs[k + 1] <= xs[k]) continue;
    const t = (xs[k] + xs[k + 1]) / 2;
    const hit = rows.map((r) => r.spans.some(([a, b]) => a <= t && t < b));
    segs.push({ from: xs[k], to: xs[k + 1], ...profile(hit, rows) });
  }
  if (!segs.length) return null;
  const top = segs.reduce((a, b) => (b.ll > a.ll ? b : a));
  const keep = segs.filter((sg) => sg.ll >= top.ll - 1.92);
  return {
    from: Math.min(...keep.map((x) => x.from)), to: Math.max(...keep.map((x) => x.to)),
    best: { from: top.from, to: top.to }, q: top.q,
    segments: segs.map((x) => ({ from: x.from, to: x.to, rel: Math.exp(x.ll - top.ll) })),
  };
}

/** max over q ∈ [0, 1] of Σ log(q·hit_i + (1 − q)·g_i) — concave in q, so a golden-section search is exact. */
function profile(hit, rows) {
  const f = (q) => rows.reduce((s, r, i) => s + Math.log((hit[i] ? q : 0) + (1 - q) * r.g), 0);
  let a = 0, b = 1;
  const phi = (Math.sqrt(5) - 1) / 2;
  for (let it = 0; it < 80; it++) {
    const c = b - phi * (b - a), d = a + phi * (b - a);
    if (f(c) < f(d)) a = c; else b = d;
  }
  const q = (a + b) / 2;
  return { q, ll: f(q) };
}

/**
 * seen: Map(path → { blob, facts: [{ key, show }] }) recorded when the agent read each file.
 * current: { blobs: Map(path → blob), extracted: [extractFile results] }.
 * Returns the changes the agent has not seen: [{ path, key, was, now, line }] (removed facts have now = null).
 */
export function agentDelta(seen, current) {
  const byPath = new Map(current.extracted.map((e) => [e.path, e]));
  const out = [];
  for (const [path, rec] of seen) {
    const blob = current.blobs.get(path);
    if (blob === rec.blob) continue;
    const ex = byPath.get(path);
    const nowFacts = new Map((ex ? ex.facts : []).map((f) => [f.key, f]));
    for (const old of rec.facts) {
      const f = nowFacts.get(old.key);
      if (!f) { out.push({ path, key: old.key, was: old.show, now: null, line: null }); continue; }
      const s = show(f);
      if (s !== old.show) out.push({ path, key: old.key, was: old.show, now: s, line: f.line + 1 });
    }
    for (const [key, f] of nowFacts) if (!rec.facts.some((o) => o.key === key)) out.push({ path, key, was: null, now: show(f), line: f.line + 1 });
  }
  return out;
}

/** What an agent "saw" in some files: the snapshot to store when it reads them. */
export function snapshotSeen(paths, current) {
  const byPath = new Map(current.extracted.map((e) => [e.path, e]));
  const seen = new Map();
  for (const p of paths) {
    const ex = byPath.get(p);
    seen.set(p, { blob: current.blobs.get(p) || null, facts: (ex ? ex.facts : []).map((f) => ({ key: f.key, show: show(f) })) });
  }
  return seen;
}

/**
 * item: { qkey, kind, value (show), source: { path, blob } | null, checkedAt (ms), category }
 * current: { blobs, extracted } or null; survival: (category, days) → probability.
 * Returns { trust, state: "certain" | "dead" | "decaying", now? , reason }.
 */
export function memoryTrust(item, current, survival, now = Date.now()) {
  if (item.source && current) {
    const blob = current.blobs.get(item.source.path);
    if (blob && blob === item.source.blob) return { trust: 1, state: "certain", reason: "source unchanged" };
    if (blob) {
      const ex = current.extracted.find((e) => e.path === item.source.path);
      const f = ex && ex.facts.find((x) => x.key === item.key);
      if (f && show(f) === item.value) return { trust: 1, state: "certain", reason: "source changed elsewhere, value still the same", blob };
      return { trust: 0, state: "dead", reason: f ? "source now says otherwise" : "value removed from source", now: f ? show(f) : null };
    }
  }
  const days = Math.max(0, (now - (item.checkedAt || now)) / DAY);
  const p = survival ? survival(item.category || item.kind || "any", days) : Math.exp(-days / 365);
  return { trust: p, state: "decaying", reason: `${item.category || item.kind || "fact"} facts like this stay true ${Math.round(p * 100)}% of the time after ${Math.round(days)} days` };
}

/**
 * Posterior staleness of a remembered fact whose source was touched k times since it was checked.
 * p = P(the value changes | its file is touched) ~ Beta(a, b), learned from the fact's own history
 * and shrunk to its kind. Exactly: P(stale) = 1 − E[(1 − p)^k] = 1 − Π_{j<k} (b + j) / (a + b + j).
 * Re-checking the B memories with the highest P(stale) minimises the expected number of stale
 * facts served (the objective is a sum, so an exchange argument proves the greedy choice optimal).
 */
export function pStale(a, b, k) {
  let keep = 1;
  for (let j = 0; j < k; j++) keep *= (b + j) / (a + b + j);
  return 1 - keep;
}

/** Re-check order under a budget: the memories most likely dead and most important first. */
export function recheckOrder(items, trusts) {
  return items.map((it, i) => ({ it, score: (1 - trusts[i].trust) * (it.importance || 1) }))
    .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).map((x) => x.it);
}

/** Survival per kind of fact from Kaplan–Meier curves: { time: curve, data: curve, … } → (kind, days) → S. */
export function survivalFromCurves(curves) {
  return (kind, days) => {
    const curve = curves[kind] || curves.any;
    if (!curve || !curve.length) return 1;
    let s = 1;
    for (const p of curve) if (p.t <= days) s = p.s;
    return s;
  };
}
