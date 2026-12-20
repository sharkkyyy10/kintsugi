// Reverse repair: sometimes the crack is in the code. A value that held for a long time, changed in a
// commit that never mentions it, while the docs (and AI answers) still agree with the old value, is a
// probable accidental regression. Deterministic: history + commit text + witnesses. No model.
import { show } from "../core/engine.mjs";
import { overlaps } from "../core/solve.mjs";
import { splitIdentifier } from "../core/text.mjs";

const DAY = 86400000;

function mentions(text, names, raws) {
  const t = text.toLowerCase();
  for (const n of names) {
    const parts = splitIdentifier(n);
    if (t.includes(n.toLowerCase())) return true;
    if (parts.length > 1 && (t.includes(parts.join(" ")) || t.includes(parts.join("_")) || t.includes(parts.join("-")))) return true;
  }
  for (const r of raws) if (r && String(r).length >= 2 && t.includes(String(r).toLowerCase())) return true;
  return false;
}

function supportsValue(v, c) {
  if (c.kind === "enum" || v.kind === "enum") return v.kind === c.kind && String(v.value).toLowerCase() === String(c.value).toLowerCase();
  if (v.kind !== c.kind || v.lo === null) return false;
  return overlaps({ lo: v.lo, hi: v.hi }, { lo: c.lo, hi: c.hi, strictLo: c.strictLo, strictHi: c.strictHi });
}

/**
 * history: factHistory(chronofold(root)); result: analyze() of the current tree (optionally with answers).
 * options: { minStableDays = 90 }
 * Returns [{ qkey, name, was, now, path, line, changedIn, stableDays, witnesses, fix }].
 */
export function probableRegressions(history, result, { minStableDays = 90 } = {}) {
  const out = [];
  for (const [qkey, list] of history) {
    if (list.length < 2 || qkey.startsWith("runtime.")) continue; // raising a minimum runtime is deliberate
    const cur = list[list.length - 1], prev = list[list.length - 2];
    if (cur.toTime !== null || !cur.from) continue;
    const stableDays = (cur.fromTime - prev.fromTime) / DAY;
    if (stableDays < minStableDays) continue;
    const names = [...new Set([...cur.names, ...prev.names])];
    const raws = [...prev.values.map((v) => v.raw), ...cur.values.map((v) => v.raw)];
    const message = `${cur.from.subject}\n${cur.from.body || ""}`;
    if (mentions(message, names, raws)) continue; // the change was announced: intentional
    if (/\b(release|releasing|version\s+\d|bump|upgrade|v\d+\.\d+|breaking|migrate|migration|deprecat)/i.test(message)) continue; // release and migration commits change values on purpose
    const q = result._Q.get(qkey);
    if (!q) continue;
    const witnesses = q.claims.filter((c) => c.status && c.status !== "ok" && prev.values.some((v) => supportsValue(v, c)));
    if (!witnesses.length) continue;
    const fact = q.facts.find((f) => ["code", "config", "data"].includes(f.cls) && f.versionRole !== "used");
    const old = prev.values.find((v) => fact && v.key === fact.key) || prev.values[0];
    out.push({
      qkey, name: names[0], was: old.show, now: fact ? show(fact) : cur.values[0].show,
      path: fact ? fact.path : cur.values[0].path, line: (fact ? fact.line : cur.values[0].line) + 1,
      changedIn: { sha: cur.from.sha, time: cur.from.time, subject: cur.from.subject, author: cur.from.author },
      stableDays: Math.round(stableDays),
      witnesses: witnesses.map((c) => ({ path: c.path, line: c.line + 1, cls: c.cls, says: show(c) })),
      fix: fact && old.raw && fact.raw !== old.raw ? { path: fact.path, start: fact.start, end: fact.end, newText: old.raw } : null,
    });
  }
  return out.sort((a, b) => b.witnesses.length - a.witnesses.length || b.stableDays - a.stableDays);
}
