// How often each kind of source is right, and the weight that follows from it. Pure.
//
// Weights are not chosen by hand. For independent witnesses with competence p, the optimal
// weighted-majority rule gives each one the log-odds weight w = log(p / (1 − p)) (Nitzan & Paroush,
// 1982). With those weights, Kintsugi's maximum-weight stabbing sweep is the exact MAP estimate of
// the true value (see solve.mjs, posteriorCells).
//
// p is a Beta posterior mean: prior pseudo-counts (a, b) plus what the doc benchmark measured on
// 18 pinned repositories at HEAD (bound, anchored claims; supported vs contradicted):
//   docs 11 / 14, comments 15 / 16, notes 3 / 3. Code and config have strong priors (they run).
// AI answers start at a weak prior and are measured by the model benchmark (P10).

export const MEASURED = {
  doc: { right: 11, wrong: 3 }, comment: { right: 15, wrong: 1 }, note: { right: 3, wrong: 0 },
};

const PRIORS = {
  code: [99, 1], data: [49, 1], config: [49, 1], manifest: [49, 1],
  frontmatter: [9, 1], field: [9, 1], table: [9, 1], doc: [9, 1], comment: [9, 1], note: [9, 1],
  answer: [7, 3],
};

export function competence(cls, measured = MEASURED) {
  const [a, b] = PRIORS[cls] || [9, 1];
  const m = measured[cls] || { right: 0, wrong: 0 };
  return (a + m.right) / (a + b + m.right + m.wrong);
}

export const logOdds = (p) => Math.log(p / (1 - p));

export const RELIABILITY = Object.fromEntries(Object.keys(PRIORS).map((k) => [k, competence(k)]));
export const WEIGHTS = Object.fromEntries(Object.keys(PRIORS).map((k) => [k, logOdds(RELIABILITY[k])]));

export function weightOf(cls) { return WEIGHTS[cls] ?? WEIGHTS.doc; }
