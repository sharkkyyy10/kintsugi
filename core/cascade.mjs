// Hallucination snowballing as a branching process, and crack arrest as its cure. Pure.
//
// A model that states one wrong fact tends to justify it with more (Zhang et al., "How Language
// Model Hallucinations Can Snowball", ICML 2024). Model the sentence stream as a chain over
// checkable sentences:
//
//   p0 = P(crack | previous checkable sentence was clean)     the spontaneous rate
//   p1 = P(crack | previous one cracked and stayed in context) the rate after an error
//
// Each crack independently begets a follow-on crack with excess probability ρ = p1 − p0, so the
// errors one spontaneous crack causes form a Galton–Watson tree with mean offspring ρ. If ρ < 1
// the expected cascade size is 1 / (1 − ρ); at ρ → 1 it diverges, which is the critical point
// of the process. Splicing the repair into the context and letting the model continue is crack
// arrest: it should pull the post-crack rate back towards p0.
//
//   pH = P(crack | previous one cracked and was spliced away)
//   arrest = (p1 − pH) / (p1 − p0)   1 = the excess is fully removed, 0 = splicing did nothing
//
// The healing proxy counts these transitions live (/kintsugi/stats); the model benchmark counts
// them offline from graded answers. Intervals are Wilson scores (well-behaved at small counts).

export function wilson(k, n, z = 1.96) {
  if (!n) return { p: null, lo: 0, hi: 1 };
  const p = k / n, d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d, h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return { p, lo: Math.max(0, c - h), hi: Math.min(1, c + h) };
}

export function newCounts() {
  return { afterClean: { n: 0, k: 0 }, afterCrack: { n: 0, k: 0 }, afterSplice: { n: 0, k: 0 } };
}

/**
 * Feed one response's checkable sentences in order: [{ cracked: bool, spliced: bool }].
 * spliced = the crack was repaired in the context the model continued from.
 */
export function countTransitions(seq, counts = newCounts()) {
  for (let i = 1; i < seq.length; i++) {
    const prev = seq[i - 1];
    const bucket = !prev.cracked ? counts.afterClean : prev.spliced ? counts.afterSplice : counts.afterCrack;
    bucket.n++;
    if (seq[i].cracked) bucket.k++;
  }
  return counts;
}

/** Estimates from counts: p0, p1, pH with intervals, ρ, expected cascade size, arrest. */
export function cascade(counts) {
  const p0 = wilson(counts.afterClean.k, counts.afterClean.n);
  const p1 = wilson(counts.afterCrack.k, counts.afterCrack.n);
  const pH = wilson(counts.afterSplice.k, counts.afterSplice.n);
  const rho = p0.p !== null && p1.p !== null ? Math.max(0, p1.p - p0.p) : null;
  const size = rho === null ? null : rho >= 1 ? Infinity : 1 / (1 - rho);
  const arrest = rho && pH.p !== null ? Math.max(-1, Math.min(1, (p1.p - pH.p) / (p1.p - p0.p))) : null;
  return { p0, p1, pH, rho, expectedCascade: size, arrest, n: counts.afterClean.n + counts.afterCrack.n + counts.afterSplice.n };
}

/** Deterministic simulation of the chain, for tests and for the plan's sanity checks. */
export function simulate({ p0, p1, pH = p0, responses = 2000, length = 12, splice = false, seed = 1 }) {
  let s = seed >>> 0;
  const r = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const counts = newCounts();
  for (let k = 0; k < responses; k++) {
    const seq = [];
    for (let i = 0; i < length; i++) {
      const prev = seq[i - 1];
      const p = !prev || !prev.cracked ? p0 : prev.spliced ? pH : p1;
      const cracked = r() < p;
      seq.push({ cracked, spliced: cracked && splice });
    }
    countTransitions(seq, counts);
  }
  return counts;
}
