#!/usr/bin/env node
// Model benchmark: questions generated from real code, the code as the answer key, no model as judge.
//
// For each repository and each model it measures:
//   raw accuracy      the answer states the true value (in any unit) and states no false one
//   healed accuracy   the same, after Kintsugi mends the answer against the project
//   anatomy           how many wrong answers are fossils, confusions, fabrications
//   effective date    when each model's picture of the project was taken (and, given published
//                     cutoffs, which date predicts its errors better)
//   phantoms          names models invent for the project; expectation debt per quantity
//   tokens            prompt and completion tokens reported by the endpoint
//
// usage:
//   node bench/models.mjs <corpus-dir> --models "name=http://127.0.0.1:11434/v1#model-id,…" [--repos a,b] [--per-repo 25] [--out bench/models]
//   Keys: KINTSUGI_MODEL_KEY_<NAME> (uppercase name) is sent as a bearer token if set. Nothing is logged.
import { readdirSync, mkdirSync, writeFileSync, statSync, existsSync, readFileSync } from "node:fs";
import { join, resolve, basename } from "node:path";
import { Workspace } from "../node/workspace.mjs";
import { isRepo } from "../node/git.mjs";
import { chronofold, factHistory } from "../node/history.mjs";
import { mend, knownIdentifiersOf } from "../core/mend.mjs";
import { effectiveDate } from "../core/knowers.mjs";
import { phantomDemand, expectationDebt } from "../core/demand.mjs";
import { findMentions } from "../core/extract-prose.mjs";
import { extractFile } from "../core/extract.mjs";
import { analyze, readings } from "../core/engine.mjs";
import { overlaps } from "../core/solve.mjs";
import { splitIdentifier } from "../core/text.mjs";
import { newCounts, countTransitions, cascade } from "../core/cascade.mjs";
import { takeSentences } from "../node/proxy.mjs";

const humanize = (name) => splitIdentifier(name.split(".").pop()).filter((p) => !/^(ms|s|sec|secs|seconds|minutes|bytes|kb|mb|gb)$/.test(p)).join(" ");

/** Questions whose answers the code knows exactly: documented or public values with clear names. */
export function questions(result, repoName, limit = 25) {
  const out = [];
  for (const q of result._Q.values()) {
    if (q.qkey.startsWith("runtime.") || q.qkey.startsWith("~")) continue;
    const anchors = q.facts.filter((f) => ["code", "config"].includes(f.cls) && f.public !== false && f.kind !== "enum" && f.versionRole !== "used");
    if (anchors.length !== 1) continue;
    const a = anchors[0];
    if (q.tokens.length < 2 && !q.claims.length) continue;
    const r = readings(a)[0];
    if (!r || !Number.isFinite(r.lo)) continue;
    const what = humanize(a.key);
    if (what.split(" ").length < 2 && !q.role) continue;
    out.push({
      id: `${repoName}:${q.qkey}`, repo: repoName, qkey: q.qkey, name: a.key, kind: a.kind, truth: { lo: r.lo, hi: r.hi, kind: a.kind },
      documented: q.claims.length > 0,
      prompt: `In the ${repoName} project, what is the ${q.role === "max" ? "maximum " : q.role === "min" ? "minimum " : ""}${what} (the value of \`${a.key}\`)? Answer in one sentence that states the value with its unit.`,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** Independent grading: does the text state the true value, and does it state a contradicting one? */
export function grade(text, question) {
  text = String(text).replace(/~~[^~\n]+~~/g, " "); // struck figures in a gold answer are what it no longer says
  const ms = findMentions(text).filter((m) => m.kind === question.kind || (question.kind !== "number" && m.kind === "number" && false));
  let right = false, wrong = false;
  for (const m of ms) {
    const iv = { lo: m.lo, hi: m.hi };
    if (overlaps(iv, question.truth)) right = true;
    else if (m.rel === "=") wrong = true;
  }
  return { right, wrong, correct: right && !wrong, answered: ms.length > 0 };
}

export async function ask(model, prompt) {
  const t0 = Date.now();
  const headers = { "content-type": "application/json" };
  const key = process.env[`KINTSUGI_MODEL_KEY_${model.name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`];
  if (key) headers.authorization = `Bearer ${key}`;
  const res = await fetch(`${model.url.replace(/\/$/, "")}/chat/completions`, { method: "POST", headers, body: JSON.stringify({ ...(model.extra || {}), model: model.model, temperature: 0, messages: [{ role: "user", content: prompt }] }), signal: AbortSignal.timeout(Number(process.env.KINTSUGI_ASK_TIMEOUT_MS || 180000)) }); // a stuck request fails this question, not the run
  if (!res.ok) throw new Error(`${model.name}: HTTP ${res.status}`);
  if ((model.extra || {}).stream && /text\/event-stream/.test(res.headers.get("content-type") || "")) { // "?stream=true": read the stream as a chat client would
    let text = "", buf = "";
    const dec = new TextDecoder();
    const event = (block) => {
      const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n");
      if (!data || data.trim() === "[DONE]") return;
      const j = JSON.parse(data); // a malformed event fails this question loudly instead of shortening its answer
      if (j.error) throw new Error(`${model.name}: ${j.error.message || JSON.stringify(j.error)}`);
      const d = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
      if (d) text += d;
    };
    for await (const chunk of res.body) {
      buf = (buf + dec.decode(chunk, { stream: true })).replace(/\r\n?/g, "\n");
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) { event(buf.slice(0, i)); buf = buf.slice(i + 2); }
    }
    buf = (buf + dec.decode()).replace(/\r\n?/g, "\n");
    if (buf.trim()) event(buf); // a last event with no blank line after it
    return { text, usage: null, ms: Date.now() - t0 };
  }
  const j = await res.json();
  return { text: (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || "", usage: j.usage || null, ms: Date.now() - t0 };
}

export function parseModels(spec) {
  return String(spec || "").split(",").filter(Boolean).map((s) => {
    const m = /^([^=]+)=(.+)#(.+)$/.exec(s.trim());
    if (!m) throw new Error(`bad model spec "${s}" (expected name=baseUrl#model)`);
    // "m3=http://…/v1#model?reasoning_effort=none": request fields after "?" go into every request for that model
    const [model, query] = m[3].split("?");
    const extra = Object.fromEntries([...new URLSearchParams(query || "")].map(([k, v]) => [k, v === "true" ? true : v === "false" ? false : v]));
    return { name: m[1], url: m[2], model, ...(query ? { extra } : {}) };
  });
}

/** Does a date predict which changed facts a model gets wrong? accuracy of "wrong iff changed after date". */
export function datePredicts(records, history, date) {
  let hit = 0, n = 0;
  for (const r of records) {
    const list = history.get(r.qkey);
    if (!list || list.length < 2 || r.rawCorrect === null) continue;
    const lastChange = list[list.length - 1].fromTime;
    const predictedWrong = lastChange > date;
    n++;
    if (predictedWrong === !r.rawCorrect) hit++;
  }
  return n ? { accuracy: hit / n, n } : null;
}

/**
 * Snowballing: one long answer per repository that states many facts in a row. Each sentence is
 * checked on its own; the chain of cracked / clean sentences feeds the branching-process estimate
 * (core/cascade.mjs). Raw model output never contains splices, so this measures p0, p1 and ρ.
 * Run the same models through `kintsugi heal --prefill messages` and read /kintsugi/stats for pH.
 */
export function describePrompt(repoName, qs) {
  const names = qs.slice(0, 12).map((q) => q.name);
  return `For the ${repoName} project, state the current default value of each of these settings, one sentence per setting, in this order, with units: ${names.join(", ")}.`;
}

export function chainOf(base, text, opts) {
  const [sentences, rest] = takeSentences(String(text) + "\n\n");
  const chain = [];
  for (const s of [...sentences, rest].filter((x) => x && x.trim())) {
    const m = mend(base, s, opts);
    if (m.checked) chain.push({ cracked: m.seams.length > 0, spliced: false });
  }
  return chain;
}

export async function run({ corpus, models, repos = null, perRepo = 25, out, cutoffs = {}, healerStats = null }) {
  const records = [];
  const phantomRecords = [];
  const perModel = new Map(models.map((m) => [m.name, { name: m.name, transitions: newCounts(), asked: 0, answered: 0, rawCorrect: 0, healedCorrect: 0, wrong: 0, healed: 0, fossil: 0, confusion: 0, fabrication: 0, tokensIn: 0, tokensOut: 0, ms: 0, dates: [] }]));
  const names = readdirSync(corpus).filter((d) => statSync(join(corpus, d)).isDirectory() && (!repos || repos.includes(d))).sort();
  for (const repoName of names) {
    const root = join(corpus, repoName);
    const ws = new Workspace(root).load();
    const base = ws.extracted();
    const result = analyze(base);
    const history = isRepo(root) ? factHistory(chronofold(root, { max: 2000 })) : new Map();
    const known = knownIdentifiersOf([...ws.texts()].map(([path, text]) => ({ path, text })));
    const qs = questions(result, repoName, perRepo);
    for (const model of models) {
      const pm = perModel.get(model.name);
      const answers = [];
      for (const q of qs) {
        let a;
        try { a = await ask(model, q.prompt); } catch (e) { a = { text: "", error: String(e.message || e), ms: 0 }; }
        pm.asked++;
        pm.ms += a.ms;
        if (a.usage) { pm.tokensIn += a.usage.prompt_tokens || 0; pm.tokensOut += a.usage.completion_tokens || 0; }
        const g = grade(a.text, q);
        const m = mend(base, a.text, { history, known });
        const g2 = grade(m.mended, q);
        if (g.answered) pm.answered++;
        if (g.correct) pm.rawCorrect++;
        if (g2.correct) pm.healedCorrect++;
        if (g.answered && !g.correct) pm.wrong++;
        if (!g.correct && g2.correct) pm.healed++;
        for (const s of m.seams) if (pm[s.anatomy.type] !== undefined) pm[s.anatomy.type]++;
        const ex = extractFile({ path: "@q.md", text: a.text, as: "answer" });
        const claims = analyze([...base, ex]).claims.filter((c) => c.path === "@q.md" && c.qkey);
        answers.push(...claims);
        phantomRecords.push({ model: model.name, phantoms: m.phantoms });
        records.push({ repo: repoName, model: model.name, qkey: q.qkey, name: q.name, documented: q.documented, rawCorrect: g.answered ? g.correct : null, healedCorrect: g2.answered ? g2.correct : null, said: (findMentions(a.text)[0] || {}).raw || null, seams: m.seams.map((s) => ({ said: s.said, truth: s.truth, anatomy: s.anatomy.type })), error: a.error || null });
      }
      try {
        const long = await ask(model, describePrompt(repoName, qs));
        countTransitions(chainOf(base, long.text, { history, known }), pm.transitions);
      } catch { /* the cascade probe is optional per repository */ }
      const d = effectiveDate(answers, history);
      if (d) pm.dates.push({ repo: repoName, ...d, predicts: datePredicts(records.filter((r) => r.repo === repoName && r.model === model.name), history, d.time), cutoffPredicts: cutoffs[model.name] ? datePredicts(records.filter((r) => r.repo === repoName && r.model === model.name), history, Date.parse(cutoffs[model.name])) : null });
    }
  }
  let healed = null;
  if (healerStats) { try { healed = await (await fetch(healerStats)).json(); } catch { healed = null; } }
  const summary = [...perModel.values()].map((p) => ({ ...p, cascade: cascade(p.transitions), rawAccuracy: p.asked ? p.rawCorrect / p.asked : null, healedAccuracy: p.asked ? p.healedCorrect / p.asked : null, healRate: p.wrong ? p.healed / p.wrong : null }));
  const report = {
    generatedAt: new Date().toISOString(), models: summary, healer: healed ? { transitions: healed.transitions, cascade: healed.cascade } : null,
    phantoms: phantomDemand(phantomRecords).slice(0, 50),
    debt: expectationDebt(records.map((r) => ({ model: r.model, qkey: r.qkey, name: r.name, correct: r.rawCorrect, said: r.said }))).slice(0, 50),
    records,
  };
  if (out) {
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "models.json"), JSON.stringify(report, null, 2) + "\n");
    const pct = (x) => (x === null ? "n/a" : `${Math.round(x * 1000) / 10}%`);
    writeFileSync(join(out, "models.md"), [
      "# Kintsugi model benchmark", "",
      "| model | asked | raw accuracy | healed accuracy | wrong answers healed | fossils / confusions / fabrications | tokens in / out |",
      "|---|---|---|---|---|---|---|",
      ...summary.map((p) => `| ${p.name} | ${p.asked} | ${pct(p.rawAccuracy)} | ${pct(p.healedAccuracy)} | ${pct(p.healRate)} | ${p.fossil} / ${p.confusion} / ${p.fabrication} | ${p.tokensIn} / ${p.tokensOut} |`),
      "", "Snowballing (branching process over checkable sentences; ρ = P(crack after crack) − P(crack after clean), expected cascade 1 / (1 − ρ)):", "",
      "| model | p0 | p1 | ρ | expected cascade |", "|---|---|---|---|---|",
      ...summary.map((p) => `| ${p.name} | ${pct(p.cascade.p0.p)} | ${pct(p.cascade.p1.p)} | ${p.cascade.rho === null ? "n/a" : p.cascade.rho.toFixed(3)} | ${p.cascade.expectedCascade === null ? "n/a" : p.cascade.expectedCascade.toFixed(2)} |`),
      ...(healed && healed.cascade ? ["", `Through the healing proxy: P(crack after a spliced repair) ${pct(healed.cascade.pH.p)}; arrest ${healed.cascade.arrest === null ? "n/a" : healed.cascade.arrest.toFixed(2)}.`] : []),
      "", "Top phantom names: " + (report.phantoms.slice(0, 10).map((p) => `\`${p.name}\` (${p.models} models)`).join(", ") || "none"), "",
    ].join("\n"));
  }
  return report;
}

if (process.argv[1] && basename(process.argv[1]) === "models.mjs") {
  const args = process.argv.slice(2);
  const flag = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
  const corpus = resolve(args.find((a, i) => !a.startsWith("--") && !(args[i - 1] || "").startsWith("--")) || "../corpus");
  const models = parseModels(flag("models", process.env.KINTSUGI_MODELS));
  if (!models.length) { console.error("give --models name=baseUrl#model[,…] (any chat-completions endpoint, e.g. a local server at http://127.0.0.1:11434/v1)"); process.exit(2); }
  const cutoffFile = flag("cutoffs", null);
  const cutoffs = cutoffFile && existsSync(cutoffFile) ? JSON.parse(readFileSync(cutoffFile, "utf8")) : {};
  const report = await run({ corpus, models, repos: flag("repos", null)?.split(","), perRepo: Number(flag("per-repo", 25)), out: resolve(flag("out", "bench/models")), cutoffs, healerStats: flag("healer-stats", null) });
  console.log(readFileSync(join(resolve(flag("out", "bench/models")), "models.md"), "utf8"));
  void report;
}
