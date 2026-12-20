// Turning cracks into product signals. Pure.
//
//   phantomDemand     identifiers that several models invent for this project, ranked: what users
//                     (and the models that serve them) expect to exist.
//   expectationDebt   quantities that models get wrong, and wrong in the same way: where the project
//                     surprises everyone, so humans will trip there too.

/** records: [{ model, phantoms: [{ name, count }] }] → [{ name, models, mentions, score }] */
export function phantomDemand(records) {
  const by = new Map();
  for (const r of records) for (const p of r.phantoms || []) {
    if (!by.has(p.name)) by.set(p.name, { name: p.name, models: new Set(), mentions: 0 });
    const e = by.get(p.name);
    e.models.add(r.model);
    e.mentions += p.count || 1;
  }
  return [...by.values()].map((e) => ({ name: e.name, models: e.models.size, mentions: e.mentions, score: e.models.size * Math.log2(1 + e.mentions) }))
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

/**
 * answers: [{ model, qkey, name, correct: boolean | null, said: string | null }]  (null = not checkable)
 * → [{ qkey, name, models, wrong, wrongRate, consensus, consensusValue, debt }]
 * debt = wrongRate × consensus: high when most models are wrong and agree on the same wrong value.
 */
export function expectationDebt(answers) {
  const by = new Map();
  for (const a of answers) {
    if (a.correct === null || a.correct === undefined) continue;
    if (!by.has(a.qkey)) by.set(a.qkey, { qkey: a.qkey, name: a.name, models: new Set(), total: 0, wrong: 0, values: new Map() });
    const e = by.get(a.qkey);
    e.models.add(a.model);
    e.total++;
    if (!a.correct) {
      e.wrong++;
      const v = String(a.said || "").toLowerCase().trim();
      e.values.set(v, (e.values.get(v) || 0) + 1);
    }
  }
  return [...by.values()].map((e) => {
    const top = [...e.values].sort((a, b) => b[1] - a[1])[0];
    const consensus = e.wrong ? top[1] / e.wrong : 0;
    const wrongRate = e.total ? e.wrong / e.total : 0;
    return { qkey: e.qkey, name: e.name, models: e.models.size, wrong: e.wrong, total: e.total, wrongRate, consensus, consensusValue: top ? top[0] : null, debt: wrongRate * consensus };
  }).sort((a, b) => b.debt - a.debt);
}
