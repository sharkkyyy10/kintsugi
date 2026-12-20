// Chronofold: one pass over first-parent history, extraction cached per (path, blob).
// For every claim it records when it was true, when it turned false, and why.
import { extractFile, classify } from "../core/extract.mjs";
import { analyze, show } from "../core/engine.mjs";
import { kaplanMeier, aalenJohansen } from "../core/survival.mjs";
import { firstParentLog, treeEntries, readBlobs } from "./git.mjs";

const DAY = 86400000;

/** Identity that survives edits to the figures: path + sentence with numbers masked + ordinal. */
function identities(claims, canonical = new Map()) {
  const seen = new Map();
  return claims.map((c) => {
    const base = `${canonical.get(c.path) || c.path}\u0000${c.masked}\u0000${c.kind}`;
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    return `${base}\u0000${n}`;
  });
}

/**
 * Build the timeline.
 * Returns {commits, events: Map(id → [{i, state:"ok"|"flagged"|"unchecked"|"absent", raw, qkey, facts}]), snapshots}
 */
export function chronofold(root, { max = 400, onProgress } = {}) {
  const { base, commits } = firstParentLog(root, { max });
  if (!commits.length) return { commits: [], events: new Map(), snapshots: 0, facts: new Map() };
  const state = new Map(); // path → blob
  if (base) for (const [p, b] of treeEntries(root, base)) if (classify(p).type !== "skip") state.set(p, b);
  // collect every blob we will need, then read them in a few processes
  const needed = new Set(state.values());
  for (const c of commits) for (const ch of c.changes) if (ch.status !== "D" && classify(ch.path).type !== "skip") needed.add(ch.blob);
  const blobs = readBlobs(root, [...needed]);
  const cache = new Map();
  const extract = (path, blob) => {
    const key = `${path}\u0000${blob}`;
    let ex = cache.get(key);
    if (!ex) {
      const buf = blobs.get(blob);
      ex = buf && !buf.includes(0) ? extractFile({ path, text: buf.toString("utf8") }) : { path, facts: [], claims: [], relations: [], stats: { sentences: 0, quantitative: 0 } };
      cache.set(key, ex);
    }
    return ex;
  };
  const meaningful = (path, blob) => { const ex = extract(path, blob); return ex.facts.length || ex.claims.length; };
  const events = new Map();
  const facts = new Map(); // qkey → [{names, values:[{kind, lo, hi, value, show, raw, key, path, line}], from, to}]
  const openFacts = new Map(); // qkey → {sig, entry}
  const canonical = new Map(); // renamed path → the path its claims were first seen under
  let prev = new Map();
  let snapshots = 0;
  const snapshot = (i) => {
    const ex = [...state].map(([p, b]) => extract(p, b));
    const r = analyze(ex);
    snapshots++;
    const ids = identities(r.claims, canonical);
    const cur = new Map();
    r.claims.forEach((c, k) => {
      const q = c.qkey ? r._Q.get(c.qkey) : null;
      const st = !c.qkey ? "unchecked" : c.status === "ok" ? (q && (q.facts.length || q.claims.length > 1) ? "ok" : "unchecked") : "flagged";
      const facts = q ? q.facts.filter((f) => f.versionRole !== "used").map((f) => `${f.key}=${show(f)}@${f.path}`).sort().join("; ") : "";
      cur.set(ids[k], { state: st, raw: String(c.raw), qkey: c.qkey || null, facts, path: c.path, line: c.line, sentence: c.sentence, cls: c.cls });
    });
    for (const [id, v] of cur) {
      const p = prev.get(id);
      if (!p || p.state !== v.state || p.raw !== v.raw || p.facts !== v.facts) push(id, { i, ...v });
    }
    for (const [id] of prev) if (!cur.has(id)) push(id, { i, state: "absent" });
    prev = cur;
    // the value history of every quantity (anchors only: code, config, data, manifests)
    const seen = new Set();
    for (const q of r._Q.values()) {
      const anchors = q.facts.filter((f) => ["code", "config", "data", "manifest"].includes(f.cls) && f.versionRole !== "used");
      if (!anchors.length) continue;
      const values = anchors.map((f) => {
        const s0 = f.scales && f.scales.length ? (f.scaleChosen ?? f.scales[0]) : 1;
        return { kind: f.kind, lo: f.kind === "enum" ? null : f.lo * s0, hi: f.kind === "enum" ? null : f.hi * s0, value: f.value ?? null, show: show(f), raw: f.raw, key: f.key, path: f.path, line: f.line };
      });
      const sig = values.map((v) => `${v.kind}|${v.lo}|${v.hi}|${v.value}`).sort().join(";");
      seen.add(q.qkey);
      const open = openFacts.get(q.qkey);
      if (open && open.sig === sig) { open.entry.values = values; continue; }
      if (open) open.entry.to = i;
      const entry = { names: [...q.names], values, from: i, to: null };
      if (!facts.has(q.qkey)) facts.set(q.qkey, []);
      facts.get(q.qkey).push(entry);
      openFacts.set(q.qkey, { sig, entry });
    }
    for (const [k, open] of openFacts) if (!seen.has(k)) { open.entry.to = i; openFacts.delete(k); }
  };
  const push = (id, e) => { if (!events.has(id)) events.set(id, []); events.get(id).push(e); };
  snapshot(-1);
  commits.forEach((c, i) => {
    let touched = false;
    for (const ch of c.changes) {
      if (ch.status === "R" && state.has(ch.from)) {
        touched = touched || meaningful(ch.from, state.get(ch.from));
        state.delete(ch.from);
        canonical.set(ch.path, canonical.get(ch.from) || ch.from);
      }
      if (ch.status === "D") { if (state.has(ch.path)) { touched = touched || meaningful(ch.path, state.get(ch.path)); state.delete(ch.path); } continue; }
      if (classify(ch.path).type === "skip") continue;
      const before = state.get(ch.path);
      state.set(ch.path, ch.blob);
      if ((before && meaningful(ch.path, before)) || meaningful(ch.path, ch.blob)) touched = true;
    }
    if (touched) snapshot(i);
    if (onProgress) onProgress(i + 1, commits.length);
  });
  return { commits, events, snapshots, facts };
}

/**
 * Value history with dates: Map(qkey → [{names, values, from:{sha,time,subject,body}|null, to:{…}|null, fromTime, toTime}]).
 * fromTime of the first interval is the first commit in the window (or earlier: unknown); toTime null = still current.
 */
export function factHistory(tl) {
  const out = new Map();
  const at = (i) => (i === null || i === undefined ? null : i < 0 ? null : tl.commits[i]);
  for (const [qkey, list] of tl.facts || []) {
    out.set(qkey, list.map((e) => {
      const f = at(e.from), t = at(e.to);
      return {
        names: e.names, values: e.values,
        from: f && { sha: f.sha, time: f.time, subject: f.subject, body: f.body || "", author: f.author }, to: t && { sha: t.sha, time: t.time, subject: t.subject, body: t.body || "", author: t.author },
        fromTime: f ? f.time : (tl.commits[0] ? tl.commits[0].time - 1 : 0), toTime: t ? t.time : null,
      };
    }));
  }
  return out;
}

const at = (commits, i) => (i < 0 ? null : commits[i]);

/**
 * When did each currently flagged claim become false, and why?
 * Returns [{path, line, sentence, kind:"drifted"|"edited-wrong"|"born-wrong"|"before-window", commit, date, author, subject, factsBefore, factsAfter}]
 */
export function dateFlags(tl) {
  const out = [];
  for (const [, evs] of tl.events) {
    const last = evs[evs.length - 1];
    if (!last || last.state !== "flagged") continue;
    let k = evs.length - 1;
    while (k > 0 && evs[k - 1].state === "flagged") k--;
    const turn = evs[k];
    const before = k > 0 ? evs[k - 1] : null;
    let kind;
    if (!before || before.state === "absent") kind = turn.i < 0 ? "before-window" : "born-wrong";
    else if (before.raw !== turn.raw) kind = "edited-wrong";
    else kind = "drifted";
    const c = at(tl.commits, turn.i);
    out.push({
      path: last.path, line: last.line, sentence: last.sentence, kind,
      commit: c ? c.sha : null, date: c ? new Date(c.time).toISOString() : null, author: c ? c.author : null, subject: c ? c.subject : null,
      factsBefore: before ? before.facts : null, factsAfter: turn.facts, staleDays: c ? Math.round((tl.commits[tl.commits.length - 1].time - c.time) / DAY) : null,
    });
  }
  return out.sort((a, b) => (a.date || "").localeCompare(b.date || ""));
}

/**
 * Truth half-life of prose claims: birth = first seen and true; death = turned false with its own
 * figures unchanged; censored = edited, deleted, or still true at the end.
 */
export function halfLife(tl) {
  const subjects = [];
  let bornWrong = 0;
  const end = tl.commits.length ? tl.commits[tl.commits.length - 1].time : 0;
  const tOf = (i) => (i < 0 ? (tl.commits[0] ? tl.commits[0].time : 0) : tl.commits[i].time);
  for (const [, evs] of tl.events) {
    if (evs[0].cls === "comment" || evs[0].cls === "frontmatter" || evs[0].cls === "field") continue;
    let born = null, raw = null;
    for (const e of evs) {
      if (born === null) {
        if (e.state === "ok") { born = tOf(e.i); raw = e.raw; }
        else if (e.state === "flagged" && e.i >= 0) bornWrong++;
        continue;
      }
      if (e.state === "absent" || e.raw !== raw || e.state === "unchecked") {
        // edited or removed is a competing event (maintenance); losing the binding is plain censoring
        subjects.push({ duration: (tOf(e.i) - born) / DAY, event: false, cause: e.state === "unchecked" && e.raw === raw ? null : "edit" });
        born = null;
        if (e.state === "ok") { born = tOf(e.i); raw = e.raw; }
        continue;
      }
      if (e.state === "flagged") { subjects.push({ duration: (tOf(e.i) - born) / DAY, event: true, cause: "drift" }); born = null; continue; }
    }
    if (born !== null) subjects.push({ duration: (end - born) / DAY, event: false, cause: null });
  }
  const aj = aalenJohansen(subjects);
  const risk = Object.fromEntries([30, 90, 365, 730].map((t) => [t, { drift: aj.at("drift", t), edit: aj.at("edit", t), naiveDrift: aj.naive(t) }]));
  return { ...kaplanMeier(subjects), bornWrong, subjects, risk };
}

/**
 * Doc-only numeric corrections: a commit that changes the figures of a prose sentence (same text otherwise)
 * and touches no code or config file. Did Kintsugi flag the sentence before the fix, and how early?
 */
export function repairs(tl) {
  const out = [];
  const proseOnly = tl.commits.map((c) => c.changes.every((ch) => { const t = classify(ch.path).type; return t === "markdown" || t === "rst" || t === "tex" || t === "skip"; }));
  for (const [, evs] of tl.events) {
    for (let k = 1; k < evs.length; k++) {
      const a = evs[k - 1], b = evs[k];
      if (a.state === "absent" || b.state === "absent" || a.raw === b.raw || b.i < 0) continue;
      if (a.cls === "comment" || !proseOnly[b.i]) continue;
      let streak = k - 1;
      while (streak > 0 && evs[streak - 1].state === "flagged" && evs[streak - 1].raw === a.raw) streak--;
      const flaggedSince = a.state === "flagged" ? tl.commits[Math.max(0, evs[streak].i)]?.time : null;
      out.push({
        path: b.path, line: b.line, from: a.raw, to: b.raw, commit: tl.commits[b.i].sha, subject: tl.commits[b.i].subject,
        bound: a.state !== "unchecked", flaggedBefore: a.state === "flagged", nowOk: b.state === "ok",
        leadDays: flaggedSince ? Math.round((tl.commits[b.i].time - flaggedSince) / DAY) : null,
      });
    }
  }
  return out;
}
