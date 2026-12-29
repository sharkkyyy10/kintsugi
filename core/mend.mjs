// Mend an AI answer: find the claims that contradict the project, repair them in gold, and say
// what kind of crack each one is. Pure: pass the project's extracted files (and, optionally, the
// value history from Chronofold).
//
// Crack anatomy, decided without any model:
//   fossil       the claimed value was true at some point in the project's history (dated)
//   confusion    the claimed value belongs to a different quantity in the project right now
//   fabrication  the value was never true anywhere the project can see

import { extractFile } from "./extract.mjs";
import { analyze, applyFixes, show } from "./engine.mjs";
import { overlaps } from "./solve.mjs";
import { splitIdentifier } from "./text.mjs";

const valueMatches = (v, c) => {
  if (c.kind === "enum" || v.kind === "enum") return v.kind === c.kind && String(v.value).toLowerCase() === String(c.value).toLowerCase();
  if (v.kind !== c.kind || v.lo === null) return false;
  const civ = { lo: c.claimLo ?? c.lo, hi: c.claimHi ?? c.hi };
  return overlaps({ lo: v.lo, hi: v.hi }, civ);
};

/** Classify one contradicted answer claim. history: Map(qkey → intervals) from factHistory(), or null. */
export function anatomy(claim, result, history = null) {
  const q = claim.qkey && result._Q.get(claim.qkey);
  if (history && q) {
    const keys = [q.qkey, ...(q.aliases || [])];
    for (const k of keys) {
      const list = history.get(k) || [];
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i];
        if (e.toTime === null) continue; // the current value is not a fossil
        const hit = e.values.find((v) => valueMatches(v, claim));
        if (hit) return { type: "fossil", value: hit.show, trueFrom: e.from ? { sha: e.from.sha, time: e.from.time, subject: e.from.subject } : null, trueUntil: e.to ? { sha: e.to.sha, time: e.to.time, subject: e.to.subject } : null };
      }
    }
  }
  for (const other of result._Q.values()) {
    if (q && other === q) continue;
    const anchors = other.facts.filter((f) => ["code", "config", "data", "manifest"].includes(f.cls) && f.versionRole !== "used");
    const hit = anchors.find((f) => f.kind === claim.kind && valueMatches({ kind: f.kind, lo: f.kind === "enum" ? null : f.lo * (f.scaleChosen ?? (f.scales ? f.scales[0] : 1)), hi: f.kind === "enum" ? null : f.hi * (f.scaleChosen ?? (f.scales ? f.scales[0] : 1)), value: f.value }, claim));
    if (hit && claim.kind !== "number") return { type: "confusion", with: hit.key, value: show(hit), path: hit.path, line: hit.line };
    if (hit && claim.kind === "number" && other.tokens.some((t) => (claim.toks || []).includes(t))) return { type: "confusion", with: hit.key, value: show(hit), path: hit.path, line: hit.line };
  }
  // without history we cannot tell "never true" from "true once": say only what is known
  return history ? { type: "fabrication" } : { type: "contradicted" };
}

/** Identifiers an answer names that exist nowhere in the project: candidate phantom features. */
export function phantoms(answerText, knownIdentifiers) {
  const out = new Map();
  const add = (name) => {
    const n = name.replace(/^--?/, "").replace(/\(\)$/, "");
    if (n.length < 3 || !/[_-]|[a-z][A-Z]/.test(n) || /^https?:/.test(n) || /\.\w{1,4}$/.test(n)) return;
    const knows = (x) => knownIdentifiers.has(x) || knownIdentifiers.has(x.toLowerCase()) || knownIdentifiers.has(splitIdentifier(x).join("_"));
    if (knows(n)) return;
    // a dotted path is known when every part exists: MULTI_DB_DEFAULTS.gracePeriod, broker_transport_options.wait_time_seconds
    if (n.includes(".") && n.split(".").every((part) => part && knows(part))) return;
    out.set(n, (out.get(n) || 0) + 1);
  };
  for (const m of answerText.matchAll(/`([^`\n]{2,80})`/g)) for (const part of m[1].split(/[^\w.$-]+/)) if (part) add(part);
  for (const m of answerText.replace(/`[^`]*`/g, " ").matchAll(/\b([a-z]+[A-Z][A-Za-z0-9]*|[A-Za-z][a-z0-9]*_[A-Za-z0-9_]+|--[a-z][a-z0-9-]+)\b/g)) add(m[1]);
  return [...out].map(([name, count]) => ({ name, count }));
}

/** Every identifier-like token in code and config: what "exists" in the project. */
export function knownIdentifiersOf(files) {
  const set = new Set();
  for (const f of files) {
    if (!f.text) continue;
    for (const m of f.text.matchAll(/[A-Za-z_$][\w$-]{2,}/g)) {
      set.add(m[0]);
      set.add(m[0].toLowerCase());
      set.add(splitIdentifier(m[0]).join("_"));
    }
  }
  return set;
}

/**
 * Mend one answer.
 * base: extracted project files (from extractFile / Workspace.extracted()).
 * options: { id, history, known (Set of identifiers), style: "gold" | "clean", blobs (Map path → blob) }
 * Returns { seams, checked, unchecked, mended, gold, phantoms }.
 */
export function mend(base, answerText, options = {}) {
  const id = options.id || "answer";
  const path = `@${id}.md`;
  const ex = extractFile({ path, text: answerText, as: "answer" });
  const r = analyze([...base, ex]);
  const answerClaims = r.claims.filter((c) => c.path === path);
  const diags = r.diagnostics.filter((d) => d.path === path && d.claimId);
  const seams = diags.map((d) => {
    const c = r.claims.find((x) => x.id === d.claimId);
    const q = r._Q.get(c.qkey);
    return {
      start: d.start, end: d.end, said: answerText.slice(d.start, d.end), truth: d.fix ? d.fix.newText : null,
      quantity: q ? [...q.names][0] : null, qkey: c.qkey, grade: d.grade === "consensus" ? "consensus" : "source",
      message: d.message, sentence: c.sentence,
      evidence: (d.related || []).map((x) => ({ path: x.path, line: x.line + 1, blob: options.blobs ? options.blobs.get(x.path) || null : null, note: x.message })),
      anatomy: anatomy(c, r, options.history || null),
    };
  });
  const checked = answerClaims.filter((c) => c.qkey && (c.status !== "ok" || (c.support && c.support.length))).length;
  const fixes = diags.filter((d) => d.fix);
  const mended = fixes.length ? applyFixes(fixes, new Map([[path, answerText]])).get(path) : answerText;
  return {
    seams, checked, unchecked: answerClaims.length - checked, total: answerClaims.length,
    mended, gold: renderGold(answerText, seams, options.style || "gold"),
    phantoms: options.known ? phantoms(answerText, options.known) : [],
  };
}

/** Render the answer with its seams: struck original, gold repair, and evidence notes. */
export function renderGold(text, seams, style = "gold") {
  const spans = seams.filter((s) => s.truth !== null).sort((a, b) => a.start - b.start);
  let out = "", at = 0;
  for (const s of spans) {
    if (s.start < at) continue;
    out += text.slice(at, s.start) + (style === "clean" ? s.truth : `~~${s.said}~~ **${s.truth}**`);
    at = s.end;
  }
  out += text.slice(at);
  if (style === "gold" && seams.length) {
    const notes = seams.map((s) => {
      const ev = s.evidence[0];
      const kind = s.anatomy.type === "fossil" ? ` (true until ${s.anatomy.trueUntil ? s.anatomy.trueUntil.subject : "an earlier change"})` : s.anatomy.type === "confusion" ? ` (that is ${s.anatomy.with})` : "";
      return `- ${s.quantity || "value"}: ${s.truth ?? "see source"}${ev ? ` — ${ev.path}:${ev.line}` : ""}${kind}`;
    });
    out += `\n\n*Mended by Kintsugi:*\n${notes.join("\n")}\n`;
  }
  return out;
}
