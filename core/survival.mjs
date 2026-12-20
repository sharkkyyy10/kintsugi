// Kaplan–Meier survival for claim lifetimes. Pure.
//
// A claim is "born" when it first appears and is true. It "dies" when it turns false while its
// own text is unchanged (the world moved, the sentence did not). It is censored when it is
// edited, deleted, or still true at the end of the window.

/**
 * subjects: [{duration (days, ≥ 0), event: boolean}]
 * Returns {curve:[{t, s, atRisk, events}], median (days or null), at:{30,90,365}, n, events}.
 */
export function kaplanMeier(subjects) {
  const n = subjects.length;
  const times = [...new Set(subjects.filter((x) => x.event).map((x) => x.duration))].sort((a, b) => a - b);
  let s = 1;
  const curve = [{ t: 0, s: 1, atRisk: n, events: 0 }];
  for (const t of times) {
    const atRisk = subjects.filter((x) => x.duration >= t).length;
    const d = subjects.filter((x) => x.event && x.duration === t).length;
    if (!atRisk) continue;
    s *= 1 - d / atRisk;
    curve.push({ t, s, atRisk, events: d });
  }
  const sAt = (t) => { let v = 1; for (const p of curve) if (p.t <= t) v = p.s; return v; };
  const half = curve.find((p) => p.s <= 0.5);
  return {
    curve,
    median: half ? half.t : null,
    at: { 30: sAt(30), 90: sAt(90), 365: sAt(365) },
    n,
    events: subjects.filter((x) => x.event).length,
    maxFollowUp: subjects.reduce((m, x) => Math.max(m, x.duration), 0),
  };
}

/** Greenwood variance → 95% band for S(t) at a time. */
export function greenwood(subjects, t) {
  const km = kaplanMeier(subjects);
  let s = 1, acc = 0;
  for (const p of km.curve.slice(1)) {
    if (p.t > t) break;
    s = p.s;
    if (p.atRisk > p.events) acc += p.events / (p.atRisk * (p.atRisk - p.events));
  }
  const se = s * Math.sqrt(acc);
  return { s, lo: Math.max(0, s - 1.96 * se), hi: Math.min(1, s + 1.96 * se) };
}

/**
 * Aalen–Johansen cumulative incidence under competing risks.
 *
 * A claim leaves the risk set in one of two ways: the world moves under it (drift) or someone
 * edits or removes the sentence (maintenance). Treating maintenance as censoring and reporting
 * 1 − KM answers "how fast would claims rot if nobody ever touched them" — a hypothetical world.
 * It overestimates the real chance that a sentence goes false before anyone touches it. The
 * Aalen–Johansen estimator answers the real-world question:
 *
 *   F_k(t) = Σ_{t_j ≤ t} S(t_j−) · d_k(t_j) / n_j,     S = KM for "any event".
 *
 * subjects: [{duration, cause: "drift" | "edit" | null}] (null = censored).
 * Returns {cif:{[cause]: curve [{t, f}]}, at(cause, t), naive(t) (1 − KM for drift), causes}.
 */
export function aalenJohansen(subjects) {
  const causes = [...new Set(subjects.map((x) => x.cause).filter(Boolean))].sort();
  const times = [...new Set(subjects.filter((x) => x.cause).map((x) => x.duration))].sort((a, b) => a - b);
  let s = 1;
  const acc = Object.fromEntries(causes.map((k) => [k, 0]));
  const cif = Object.fromEntries(causes.map((k) => [k, [{ t: 0, f: 0 }]]));
  for (const t of times) {
    const atRisk = subjects.filter((x) => x.duration >= t).length;
    if (!atRisk) continue;
    let dAll = 0;
    for (const k of causes) {
      const d = subjects.filter((x) => x.cause === k && x.duration === t).length;
      if (d) { acc[k] += s * d / atRisk; cif[k].push({ t, f: acc[k] }); }
      dAll += d;
    }
    s *= 1 - dAll / atRisk;
  }
  const at = (k, t) => { let v = 0; for (const p of cif[k] || []) if (p.t <= t) v = p.f; return v; };
  const km = kaplanMeier(subjects.map((x) => ({ duration: x.duration, event: x.cause === "drift" })));
  const naiveAt = (t) => { let v = 1; for (const p of km.curve) if (p.t <= t) v = p.s; return 1 - v; };
  return { cif, at, naive: naiveAt, causes, n: subjects.length };
}
