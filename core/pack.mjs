// Verified context packs for agents. Pure.
//
// A pack holds only statements that are checked and currently agree with their sources:
// one statement per quantity (so two facts in a pack can never contradict each other),
// each with evidence an agent can re-verify (git blob id + byte span). Stale prose is listed
// separately as "do not trust", so an agent knows which docs are lying.

import { canon, tokenize, isStop } from "./text.mjs";
import { show } from "./engine.mjs";

const approxTokens = (s) => Math.ceil(s.length / 4);

function queryTokens(q) {
  return new Set(tokenize(q).map((t) => t.tok).filter((t) => !isStop(t)));
}

/**
 * result: from analyze(). blobs: Map(path → git blob id). options: {budget (tokens), limit}
 * Returns {query, budget, used, statements:[], untrusted:[], omitted}.
 */
export function buildPack(result, query, blobs = new Map(), { budget = 1500, limit = 40 } = {}) {
  const qt = queryTokens(query || "");
  const Q = result._Q;
  const scored = [];
  for (const q of Q.values()) {
    if (!q.facts.length && !q.claims.length) continue;
    const words = new Set([...q.tokens, ...[...q.names].flatMap((n) => tokenize(n).map((t) => t.tok))]);
    for (const c of q.claims) for (const t of c.toks || []) words.add(t);
    let score = 0;
    for (const t of qt) if (words.has(t)) score += q.tokens.includes(t) ? 3 : 1;
    if (qt.size && !score) continue;
    scored.push({ q, score });
  }
  scored.sort((a, b) => b.score - a.score || a.q.qkey.localeCompare(b.q.qkey));
  const statements = [];
  const untrusted = [];
  let used = 0, omitted = 0;
  const evidence = (x) => ({ path: x.path, line: x.line + 1, blob: blobs.get(x.path) || null, start: x.start ?? x.numStart, end: x.end ?? x.numEnd });
  for (const { q } of scored) {
    if (statements.length >= limit) { omitted++; continue; }
    const contested = q.claims.some((c) => c.status === "contested");
    if (contested) { omitted++; continue; }
    const anchors = q.facts.filter((f) => ["code", "config", "data", "manifest"].includes(f.cls) && f.versionRole !== "used");
    const okClaims = q.claims.filter((c) => c.status === "ok" && (c.support && c.support.length || !anchors.length));
    let st;
    if (anchors.length) {
      const a = anchors.slice().sort((x, y) => y.weight - x.weight)[0];
      st = {
        quantity: [...q.names][0], value: show(a), verified: "source",
        evidence: [evidence(a), ...okClaims.slice(0, 2).map(evidence)],
        agreeing: okClaims.length, text: `${[...q.names][0]} = ${show(a)}`,
      };
    } else if (okClaims.length >= 2) {
      st = { quantity: [...q.names][0], value: show(okClaims[0]), verified: "consensus", evidence: okClaims.slice(0, 3).map(evidence), agreeing: okClaims.length, text: `${[...q.names][0]} = ${show(okClaims[0])}` };
    } else { omitted++; continue; }
    const cost = approxTokens(JSON.stringify(st));
    if (used + cost > budget) { omitted++; continue; }
    used += cost;
    statements.push(st);
    for (const c of q.claims.filter((x) => x.status === "contradicted" || x.status === "disputed")) {
      untrusted.push({ path: c.path, line: c.line + 1, says: show(c), truth: st.value, sentence: c.sentence.slice(0, 200) });
    }
  }
  return { query, budget, used, statements, untrusted, omitted, note: "Each statement agrees with its evidence at the listed git blob. Verify with: git cat-file -p <blob>, then read bytes [start, end)." };
}
