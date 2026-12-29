// Command line. Every command works on a folder; history commands need a git repository.
import { readFileSync, writeFileSync, existsSync, mkdirSync, chmodSync } from "node:fs";
import { join, resolve } from "node:path";
import { Workspace } from "./workspace.mjs";
import { isRepo, repoTop, gitText } from "./git.mjs";
import { chronofold, dateFlags, halfLife, repairs } from "./history.mjs";
import { applyFixes, explain, show } from "../core/engine.mjs";
import { buildPack } from "../core/pack.mjs";
import { VERSION } from "../core/index.mjs";
import { mend, knownIdentifiersOf } from "../core/mend.mjs";
import { effectiveDate } from "../core/knowers.mjs";
import { factHistory } from "./history.mjs";
import { probableRegressions } from "./reverse.mjs";
import { lineage } from "./lineage.mjs";
import { Ledger } from "./ledger.mjs";
import { extractFile } from "../core/extract.mjs";
import { analyze } from "../core/engine.mjs";

const HELP = `kintsugi ${VERSION} — find the cracks between your docs, configs and code

usage: kintsugi <command> [path] [options]

  check [path]           report contradictions (default command)
      --format text|json|github|sarif   --fail-on error|warning|never   --staged
  fix [path]             show unit-aware repairs; --write applies them
  why <file>:<line>      explain one sentence or definition
  history [path]         when each crack appeared, and which commit caused it   --max N
  halflife [path]        truth half-life of prose claims (Kaplan–Meier)       --max N --json
  coverage [path]        how much of the prose is machine-checkable
  gaps [path]            values defined in code/config that no doc mentions
  pack "<query>" [path]  verified context for an agent   --budget N
  graph [path]           files linked by the quantities they share (JSON)
  report [path]          summary JSON (for badges and dashboards)   --out FILE
  hook install [path]    pre-commit hook: block commits that add new cracks
  mend <answer|-> [path] repair an AI answer in gold, with the anatomy of each crack   --json --clean
  knows <answers…> [--repo path]  when a model's picture of the project was taken (effective date)
  regressions [path] --experimental   values that probably changed by accident (unproven: see kintsugi.EVAL.md)
  lineage [path] --experimental   lines one commit moved together and that have since come apart   --max N --json
  demand <models.json>   names models invent (phantom demand) and values they all get wrong (expectation debt)
  heal [path]            healing proxy for any model   --upstream URL --protocol chat|messages|openai|anthropic|ollama|vllm … --prefill none|messages|vllm --port N
  lsp | mcp              language server / MCP server on stdio
  version | help
`;

const BOOLEAN_FLAGS = ["write", "staged", "json", "no-color", "quiet", "clean", "no-history", "experimental", "no-ledger"];

function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split("=");
      if (v !== undefined) args.flags[k] = BOOLEAN_FLAGS.includes(k) ? !/^(false|0|no|off)$/i.test(v) : v; // --no-ledger=false means false
      else if (BOOLEAN_FLAGS.includes(k)) args.flags[k] = true;
      else args.flags[k] = argv[++i];
    } else args._.push(a);
  }
  return args;
}

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s, on = tty) => (on ? `\x1b[${code}m${s}\x1b[0m` : s);
const gold = (s) => c("38;5;178", s), dim = (s) => c("2", s), red = (s) => c("31", s), yellow = (s) => c("33", s), cyan = (s) => c("36", s);
const SEV = { error: 3, warning: 2, info: 1, hint: 0 };

function load(path, { staged = false } = {}) {
  const root = resolve(path || ".");
  if (!existsSync(root)) throw usage(`no such folder: ${root}`);
  const ws = new Workspace(root);
  if (staged) {
    if (!isRepo(root)) throw usage("--staged needs a git repository");
    ws.root = repoTop(root);
    ws.loadRev(":");
  } else ws.load();
  return ws;
}

function usage(msg) { const e = new Error(msg); e.usage = true; return e; }

function textReport(r, out) {
  if (!r.diagnostics.length) out.push(gold("✓ no cracks found") + dim(`  (${r.coverage.checked} claims checked, ${r.coverage.facts} values read)`));
  for (const d of r.diagnostics) {
    const sev = d.severity === "error" ? red("error") : d.severity === "warning" ? yellow("warn ") : cyan(d.severity.padEnd(5));
    out.push(`${sev} ${gold(`${d.path}:${d.line + 1}`)}  ${d.message}${d.pWrong != null ? dim(`  [P(wrong) ${pct(d.pWrong)}]`) : ""}`);
    if (d.fix) out.push(dim(`      fix: "${d.fix.newText}"`));
  }
  const cv = r.coverage;
  out.push(dim(`\n${r.diagnostics.length} crack${r.diagnostics.length === 1 ? "" : "s"} · ${cv.checked}/${cv.quantitative} quantitative sentences checked (${Math.round(cv.checkable * 100)}%) · ${cv.facts} values from code and config`));
}

/** A probability as a short percentage that never rounds to a false 0% or 100%. */
export function pct(p) {
  if (p >= 0.9995) return ">99.9%";
  if (p <= 0.0005) return "<0.1%";
  const v = p * 100;
  return `${v >= 99 || v < 1 ? v.toFixed(1) : Math.round(v)}%`;
}

function sarif(r) {
  return {
    version: "2.1.0",
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    runs: [{
      tool: { driver: { name: "kintsugi", version: VERSION, informationUri: "https://github.com/sharkkyyy10/kintsugi", rules: [...new Set(r.diagnostics.map((d) => d.code))].map((id) => ({ id })) } },
      results: r.diagnostics.map((d) => ({
        ruleId: d.code, level: d.severity === "error" ? "error" : d.severity === "warning" ? "warning" : "note",
        message: { text: d.message },
        ...(d.pWrong != null ? { properties: { pWrong: d.pWrong } } : {}),
        locations: [{ physicalLocation: { artifactLocation: { uri: d.path }, region: { startLine: d.line + 1 } } }],
      })),
    }],
  };
}

const ghEscape = (s) => String(s).replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const ghProp = (s) => ghEscape(s).replace(/:/g, "%3A").replace(/,/g, "%2C");

function graph(r) {
  const nodes = new Map();
  const edges = new Map();
  for (const q of r._Q.values()) {
    const paths = [...new Set([...q.facts.map((f) => f.path), ...q.claims.map((x) => x.path)])];
    for (const p of paths) nodes.set(p, (nodes.get(p) || 0) + 1);
    for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) {
      const k = [paths[i], paths[j]].sort().join("\u0000");
      if (!edges.has(k)) edges.set(k, { source: paths[i], target: paths[j], quantities: [] });
      edges.get(k).quantities.push([...q.names][0]);
    }
  }
  return { nodes: [...nodes].map(([id, n]) => ({ id, quantities: n })), edges: [...edges.values()] };
}

export function report(r, root) {
  const checked = r.coverage.checked;
  const flagged = r.diagnostics.filter((d) => d.claimId).length;
  return {
    tool: "kintsugi", version: VERSION, generatedAt: new Date().toISOString(), root: root ? root.split("/").pop() : null,
    cracks: r.diagnostics.length, errors: r.diagnostics.filter((d) => d.severity === "error").length,
    truth: checked ? Math.max(0, (checked - flagged) / checked) : null,
    coverage: r.coverage, gaps: r.gaps.length,
    diagnostics: r.diagnostics.map((d) => ({ path: d.path, line: d.line + 1, severity: d.severity, code: d.code, message: d.message, ...(d.pWrong != null ? { pWrong: +d.pWrong.toFixed(6) } : {}) })),
  };
}

/**
 * Kintsugi is vendor-agnostic: it speaks the two wire shapes nearly every model server uses.
 * Vendor names are accepted as aliases for the shape they popularised.
 */
export const PROTOCOL_ALIASES = {
  chat: "chat", openai: "chat", "openai-compatible": "chat", vllm: "chat", ollama: "chat", "llama.cpp": "chat", lmstudio: "chat", groq: "chat", mistral: "chat", together: "chat", openrouter: "chat", deepseek: "chat",
  messages: "messages", anthropic: "messages",
};

export async function main(argv, io = { out: (s) => process.stdout.write(s + "\n"), err: (s) => process.stderr.write(s + "\n") }) {
  const args = parseArgs(argv);
  let cmd = args._[0] || "check";
  if (!["check", "fix", "why", "history", "halflife", "coverage", "gaps", "pack", "graph", "report", "hook", "lsp", "mcp", "version", "help", "mend", "knows", "regressions", "lineage", "heal", "demand"].includes(cmd)) {
    if (existsSync(cmd)) { args._.unshift("check"); cmd = "check"; } else { io.err(HELP); return 2; }
  }
  const out = [];
  const flush = () => { if (out.length) io.out(out.join("\n")); out.length = 0; };
  try {
    switch (cmd) {
      case "help": io.out(HELP); return 0;
      case "version": io.out(VERSION); return 0;
      case "lsp": { const { startLsp } = await import("./lsp.mjs"); await startLsp(); return 0; }
      case "mcp": { const { startMcp } = await import("./mcp.mjs"); await startMcp(); return 0; }
      case "check": {
        const ws = load(args._[1], { staged: !!args.flags.staged });
        let r = ws.analyze();
        if (args.flags.staged) {
          const head = new Workspace(ws.root).loadRev("HEAD").analyze();
          const known = new Set(head.diagnostics.map((d) => `${d.path}\u0000${d.code}\u0000${d.message}`));
          r = { ...r, diagnostics: r.diagnostics.filter((d) => !known.has(`${d.path}\u0000${d.code}\u0000${d.message}`)) };
        }
        const fmt = args.flags.format || (args.flags.json ? "json" : "text");
        if (fmt === "json") out.push(JSON.stringify(report(r, ws.root), null, 2));
        else if (fmt === "sarif") out.push(JSON.stringify(sarif(r), null, 2));
        else if (fmt === "github") {
          for (const d of r.diagnostics) out.push(`::${d.severity === "error" ? "error" : d.severity === "warning" ? "warning" : "notice"} file=${ghProp(d.path)},line=${d.line + 1},title=${ghProp("kintsugi " + d.code)}::${ghEscape(d.message)}`);
          textReport(r, out);
        } else textReport(r, out);
        flush();
        const failOn = args.flags["fail-on"] || "error";
        if (failOn === "never") return 0;
        return r.diagnostics.some((d) => SEV[d.severity] >= SEV[failOn]) ? 1 : 0;
      }
      case "fix": {
        const ws = load(args._[1]);
        const r = ws.analyze();
        const fixes = r.diagnostics.filter((d) => d.fix);
        if (!fixes.length) { out.push(gold("nothing to fix automatically")); flush(); return 0; }
        const texts = ws.texts();
        for (const d of fixes) {
          const t = texts.get(d.fix.path);
          out.push(`${gold(`${d.path}:${d.line + 1}`)}  ${red("- " + t.slice(d.fix.start, d.fix.end))}  ${c("32", "+ " + d.fix.newText)}`);
        }
        if (args.flags.write) {
          const changed = applyFixes(fixes, texts);
          for (const [p, text] of changed) writeFileSync(join(ws.root, p), text);
          out.push(gold(`\nrepaired ${fixes.length} sentence${fixes.length === 1 ? "" : "s"} in ${changed.size} file${changed.size === 1 ? "" : "s"}`));
        } else out.push(dim("\n(dry run: add --write to apply)"));
        flush();
        return 0;
      }
      case "why": {
        const spec = args._[1];
        const m = spec && /^(.+):(\d+)$/.exec(spec);
        if (!m) throw usage("usage: kintsugi why <file>:<line>");
        const ws = load(args._[2] || ".");
        const r = ws.analyze();
        const text = ws.texts().get(m[1]);
        if (text === undefined) throw usage(`not an analysed file: ${m[1]}`);
        const lines = text.split("\n");
        const lineNo = Number(m[2]) - 1;
        let offset = 0;
        for (let i = 0; i < lineNo && i < lines.length; i++) offset += lines[i].length + 1;
        let e = null;
        for (let k = 0; k <= (lines[lineNo] || "").length && !e; k += 4) e = explain(r, m[1], offset + k);
        if (!e) { out.push(dim("nothing checkable on that line")); flush(); return 0; }
        if (args.flags.json) { out.push(JSON.stringify(e, null, 2)); flush(); return 0; }
        out.push(gold(e.kind === "claim" ? `“${e.target.sentence}”` : `${e.target.key} = ${e.target.value}`));
        if (e.quantity) out.push(`quantity: ${e.quantity.names.join(", ")} ${dim(`(${e.quantity.kind || "?"}${e.quantity.role ? ", " + e.quantity.role : ""})`)}`);
        if (e.kind === "claim") out.push(`status: ${e.target.status}  ${dim(`bound by ${e.target.binding || "nothing"}`)}`);
        for (const f of e.facts) out.push(`  ${cyan("source")} ${f.key} = ${f.value}  ${dim(`${f.path}:${f.line + 1} (${f.cls}${f.versionRole ? ", " + f.versionRole : ""})`)}`);
        for (const x of e.claims) out.push(`  ${x.status === "ok" ? gold("claim ") : red("claim ")} ${x.says}  ${dim(`${x.path}:${x.line + 1} ${x.status}`)}`);
        if (e.diagnostic) out.push(`\n${e.diagnostic.message}`);
        if (isRepo(ws.root) && e.kind === "claim" && e.target.status !== "ok") {
          const when = dateFlags(chronofold(ws.root, { max: Number(args.flags.max) || 400 })).find((x) => x.path === e.target.path && x.sentence === e.target.sentence);
          if (when) out.push(dim(describeWhen(when)));
        }
        flush();
        return 0;
      }
      case "history": {
        const root = resolve(args._[1] || ".");
        if (!isRepo(root)) throw usage("history needs a git repository");
        const tl = chronofold(repoTop(root), { max: Number(args.flags.max) || 400 });
        const flags = dateFlags(tl);
        if (args.flags.json) { out.push(JSON.stringify(flags, null, 2)); flush(); return 0; }
        if (!flags.length) out.push(gold("✓ nothing is currently false"));
        for (const f of flags) out.push(`${gold(`${f.path}:${f.line + 1}`)}  ${f.sentence.slice(0, 90)}\n      ${dim(describeWhen(f))}`);
        out.push(dim(`\n${tl.commits.length} commits read, ${tl.snapshots} snapshots solved`));
        flush();
        return 0;
      }
      case "halflife": {
        const root = resolve(args._[1] || ".");
        if (!isRepo(root)) throw usage("halflife needs a git repository");
        const tl = chronofold(repoTop(root), { max: Number(args.flags.max) || 2000 });
        const hl = halfLife(tl);
        const rp = repairs(tl);
        const summary = { commits: tl.commits.length, claims: hl.n, deaths: hl.events, bornWrong: hl.bornWrong, medianDays: hl.median, survival: hl.at, maxFollowUpDays: Math.round(hl.maxFollowUp), docRepairs: rp.length, repairsFlaggedBefore: rp.filter((x) => x.flaggedBefore).length, risk: hl.risk };
        if (args.flags.json) { out.push(JSON.stringify({ ...summary, curve: hl.curve, repairs: rp }, null, 2)); flush(); return 0; }
        out.push(gold("truth half-life of prose claims"));
        out.push(`  claims observed  ${hl.n}   turned false: ${hl.events}   born false: ${hl.bornWrong}`);
        out.push(`  median lifetime  ${hl.median === null ? `more than ${Math.round(hl.maxFollowUp)} days (fewer than half died)` : `${Math.round(hl.median)} days`} ${dim("(if nobody ever edited them)")}`);
        out.push(`  still true after 30 / 90 / 365 days: ${[30, 90, 365].map((t) => `${Math.round(hl.at[t] * 100)}%`).join(" / ")}`);
        out.push(`  real chance a claim went false before anyone edited it (Aalen–Johansen), 1 / 2 years: ${pct(hl.risk[365].drift)} / ${pct(hl.risk[730].drift)}`);
        out.push(dim(`  (1 − Kaplan–Meier, which pretends edits never happen, would say ${pct(hl.risk[365].naiveDrift)} / ${pct(hl.risk[730].naiveDrift)}; edited or removed within 2 years: ${pct(hl.risk[730].edit)})`));
        out.push(`  doc-only numeric fixes: ${rp.length}, flagged beforehand: ${summary.repairsFlaggedBefore}`);
        flush();
        return 0;
      }
      case "coverage": {
        const ws = load(args._[1]);
        const r = ws.analyze();
        const cv = r.coverage;
        if (args.flags.json) { out.push(JSON.stringify(cv, null, 2)); flush(); return 0; }
        out.push(gold(`${Math.round(cv.checkable * 100)}% of quantitative sentences are machine-checked`));
        out.push(`  sentences ${cv.sentences} · with figures ${cv.quantitative} · claims ${cv.claims} · bound ${cv.bound} · checked ${cv.checked} · cracked ${cv.flagged}`);
        out.push(`  values read from code and config: ${cv.facts}`);
        flush();
        return 0;
      }
      case "gaps": {
        const ws = load(args._[1]);
        const r = ws.analyze();
        if (args.flags.json) { out.push(JSON.stringify(r.gaps, null, 2)); flush(); return 0; }
        if (!r.gaps.length) out.push(gold("✓ every named value is mentioned somewhere in the docs"));
        for (const g of r.gaps) out.push(`${gold(g.name)} = ${g.value}  ${dim(`${g.path}:${g.line + 1}`)}`);
        flush();
        return 0;
      }
      case "pack": {
        const query = args._[1] || "";
        const ws = load(args._[2] || ".");
        const r = ws.analyze();
        out.push(JSON.stringify(buildPack(r, query, ws.blobs(), { budget: Number(args.flags.budget) || 1500 }), null, 2));
        flush();
        return 0;
      }
      case "graph": {
        const ws = load(args._[1]);
        out.push(JSON.stringify(graph(ws.analyze()), null, 2));
        flush();
        return 0;
      }
      case "report": {
        const ws = load(args._[1]);
        const rep = report(ws.analyze(), ws.root);
        if (args.flags.out) { mkdirSync(resolve(args.flags.out, ".."), { recursive: true }); writeFileSync(resolve(args.flags.out), JSON.stringify(rep, null, 2) + "\n"); out.push(gold(`wrote ${args.flags.out}`)); }
        else out.push(JSON.stringify(rep, null, 2));
        flush();
        return 0;
      }
      case "mend": {
        const src = args._[1];
        if (!src) throw usage("usage: kintsugi mend <answer-file | -> [path]");
        const text = src === "-" ? readFileSync(0, "utf8") : readFileSync(resolve(src), "utf8");
        const ws = load(args._[2] || ".");
        const history = isRepo(ws.root) && !args.flags["no-history"] ? factHistory(chronofold(repoTop(ws.root), { max: Number(args.flags.max) || 400 })) : null;
        const known = knownIdentifiersOf([...ws.texts()].map(([path, t]) => ({ path, text: t })));
        const r = mend(ws.extracted(), text, { history, known, blobs: ws.blobs(), style: args.flags.clean ? "clean" : "gold" });
        if (args.flags.json) { out.push(JSON.stringify({ seams: r.seams, checked: r.checked, unchecked: r.unchecked, phantoms: r.phantoms, mended: r.mended }, null, 2)); flush(); return r.seams.length ? 1 : 0; }
        out.push(args.flags.clean ? r.mended : r.gold);
        out.push(dim(`\n${r.seams.length} crack${r.seams.length === 1 ? "" : "s"} mended · ${r.checked} of ${r.total} claims checked${r.phantoms.length ? ` · names that exist nowhere in the project: ${r.phantoms.map((p) => p.name).join(", ")}` : ""}`));
        for (const s2 of r.seams) out.push(dim(`  ${s2.anatomy.type}: ${s2.said} → ${s2.truth}${s2.anatomy.type === "fossil" && s2.anatomy.trueUntil ? ` (true until ${s2.anatomy.trueUntil.sha.slice(0, 7)} “${s2.anatomy.trueUntil.subject}”)` : s2.anatomy.type === "confusion" ? ` (that is ${s2.anatomy.with})` : ""}`));
        flush();
        return r.seams.length ? 1 : 0;
      }
      case "knows": {
        const files = args._.slice(1);
        if (!files.length) throw usage("usage: kintsugi knows <answer files…> [--repo path]");
        const root = resolve(args.flags.repo || ".");
        if (!isRepo(root)) throw usage("knows needs the project's git history (--repo)");
        const ws = new Workspace(root).load();
        const history = factHistory(chronofold(repoTop(root), { max: Number(args.flags.max) || 2000 }));
        const claims = [];
        files.forEach((f, i) => {
          const ex = extractFile({ path: `@a${i}.md`, text: readFileSync(resolve(f), "utf8"), as: "answer" });
          const r = analyze([...ws.extracted(), ex]);
          claims.push(...r.claims.filter((c) => c.path === ex.path && c.qkey));
        });
        const d = effectiveDate(claims, history);
        if (args.flags.json) { out.push(JSON.stringify(d, null, 2)); flush(); return 0; }
        if (!d) { out.push(dim("nothing in these answers can be dated against the project's history")); flush(); return 0; }
        out.push(gold(`knows the project as of ${new Date(d.from).toISOString().slice(0, 10)} … ${new Date(d.to).toISOString().slice(0, 10)}`));
        out.push(`  ${d.explained} of ${d.considered} datable claims agree with that moment · ${d.current} current · ${d.fossils} fossils · ${d.never} never true`);
        if (d.support) out.push(dim(`  likelihood support (≥ 14.7% of the best): ${new Date(d.support.from).toISOString().slice(0, 10)} … ${new Date(d.support.to).toISOString().slice(0, 10)} · the model repeats the snapshot ${pct(d.support.q)} of the time`));
        flush();
        return 0;
      }
      case "regressions": {
        // P14 kill test: no candidates on the 42-repository extended corpus, so the command is experimental
        if (!args.flags.experimental) throw usage("regressions is experimental: it found no candidates on the benchmark corpus (see kintsugi.EVAL.md). Run it with --experimental.");
        const root = resolve(args._[1] || ".");
        if (!isRepo(root)) throw usage("regressions needs a git repository");
        const top = repoTop(root);
        const history = factHistory(chronofold(top, { max: Number(args.flags.max) || 2000 }));
        const r = new Workspace(top).load().analyze();
        const regs = probableRegressions(history, r, { minStableDays: Number(args.flags["min-days"]) || 90 });
        if (args.flags.json) { out.push(JSON.stringify(regs, null, 2)); flush(); return 0; }
        if (!regs.length) out.push(gold("✓ no value looks like it changed by accident"));
        for (const g of regs) {
          out.push(`${yellow("probable regression")} ${gold(`${g.path}:${g.line}`)}  ${g.name}: ${g.was} → ${g.now}`);
          out.push(dim(`      held for ${g.stableDays} days; changed in ${g.changedIn.sha.slice(0, 7)} “${g.changedIn.subject}”, which never mentions it; ${g.witnesses.length} source${g.witnesses.length === 1 ? "" : "s"} still say ${g.was}`));
          if (g.fix) out.push(dim(`      fix: restore ${g.fix.newText}`));
        }
        flush();
        return 0;
      }
      case "lineage": {
        if (!args.flags.experimental) throw usage("lineage is experimental: its hints come from history alone (see kintsugi.EVAL.md). Run it with --experimental.");
        const root = resolve(args._[1] || ".");
        if (!isRepo(root)) throw usage("lineage needs a git repository");
        const l = await lineage(repoTop(root), { max: Number(args.flags.max) || 5000 });
        if (args.flags.json) { out.push(JSON.stringify(l, null, 2)); flush(); return 0; }
        for (const a of l.apart) {
          const [left, moved] = a.behind === "doc" ? [a.doc, a.code] : [a.code, a.doc];
          out.push(`${yellow("left behind?")} ${gold(`${left.path}:${left.line + 1}`)}  still ${left.value}, but ${moved.path}:${moved.line + 1} is ${moved.value} now`);
          out.push(dim(`      ${left.text.slice(0, 160)}`));
          out.push(dim(`      commit ${a.tied.commit.slice(0, 7)} moved both to ${a.tied.value} together`));
        }
        out.push(dim(`${l.apart.length} left behind · ${l.agree} of ${l.alive} pairs tied by history still agree`));
        flush();
        return 0;
      }
      case "demand": {
        const file = args._[1];
        if (!file || !existsSync(file)) throw usage("demand needs a models.json from bench/models.mjs");
        const report = JSON.parse(readFileSync(file, "utf8"));
        const phantoms = report.phantoms || [], debt = (report.debt || []).filter((d) => d.wrong > 0);
        if (args.flags.json) { out.push(JSON.stringify({ phantoms, debt }, null, 2)); flush(); return 0; }
        out.push(gold("Phantom demand") + dim("  names models expect that the project does not have"));
        if (!phantoms.length) out.push(dim("  none"));
        for (const p of phantoms.slice(0, Number(args.flags.top) || 20)) out.push(`  ${p.name}  ${dim(`${p.models} model${p.models === 1 ? "" : "s"}, ${p.mentions} mention${p.mentions === 1 ? "" : "s"}`)}`);
        out.push("", gold("Expectation debt") + dim("  values models get wrong, and wrong the same way"));
        if (!debt.length) out.push(dim("  none"));
        for (const d of debt.slice(0, Number(args.flags.top) || 20)) out.push(`  ${d.name || d.qkey}  ${dim(`${d.wrong} of ${d.total} wrong, ${Math.round(d.consensus * 100)}% agree on ${d.consensusValue ?? "?"}; debt ${d.debt.toFixed(2)}`)}`);
        flush();
        return 0;
      }
      case "heal": {
        const { createHealer } = await import("./proxy.mjs");
        const root = resolve(args._[1] || ".");
        const ws = new Workspace(root).load();
        const upstream = args.flags.upstream || process.env.KINTSUGI_UPSTREAM;
        if (!upstream) throw usage("usage: kintsugi heal [path] --upstream https://api.example.com --protocol chat|messages [--prefill none|messages|vllm] [--port 8788] [--no-ledger]");
        const provider = PROTOCOL_ALIASES[String(args.flags.protocol || "chat").toLowerCase()];
        if (!provider) throw usage(`--protocol must be one of ${Object.keys(PROTOCOL_ALIASES).join(", ")} (chat = /v1/chat/completions, messages = /v1/messages)`);
        const history = isRepo(root) && !args.flags["no-history"] ? factHistory(chronofold(repoTop(root), { max: 400 })) : null;
        const server = createHealer({
          base: ws.extracted(), blobs: ws.blobs(), history, known: knownIdentifiersOf([...ws.texts()].map(([path, t]) => ({ path, text: t }))),
          ledger: args.flags["no-ledger"] ? null : Ledger.open(root), upstream, provider, prefill: args.flags.prefill || (provider === "messages" ? "messages" : "none"),
          style: args.flags.clean ? "clean" : "gold",
        });
        const port = Number(args.flags.port) || 8788;
        await new Promise((r) => server.listen(port, args.flags.host || "127.0.0.1", r));
        io.err(gold(`healing ${provider} traffic for ${root} on http://${args.flags.host || "127.0.0.1"}:${port} → ${upstream}`));
        await new Promise(() => {});
        return 0;
      }
      case "hook": {
        if (args._[1] !== "install") throw usage("usage: kintsugi hook install [path]");
        const root = resolve(args._[2] || ".");
        if (!isRepo(root)) throw usage("hook install needs a git repository");
        const top = repoTop(root);
        const custom = gitText(top, ["config", "--get", "core.hooksPath"], { allowFail: true })?.trim();
        const dir = custom ? resolve(top, custom) : resolve(top, gitText(top, ["rev-parse", "--git-dir"]).trim(), "hooks");
        const file = join(dir, "pre-commit");
        const line = `npx --yes github:sharkkyyy10/kintsugi check --staged --fail-on error`;
        if (existsSync(file)) {
          const cur = readFileSync(file, "utf8");
          if (cur.includes("kintsugi")) { out.push(gold("hook already installed")); flush(); return 0; }
          out.push(yellow(`a pre-commit hook already exists at ${file}; add this line to it:\n  ${line}`));
          flush();
          return 0;
        }
        mkdirSync(dir, { recursive: true });
        writeFileSync(file, `#!/bin/sh\n# Block commits that add new contradictions between docs, configs and code.\n${line}\n`);
        chmodSync(file, 0o755);
        out.push(gold(`installed ${file}`));
        flush();
        return 0;
      }
    }
  } catch (err) {
    flush();
    io.err((err.usage ? "" : "kintsugi: ") + err.message);
    return err.usage ? 2 : 1;
  }
  return 0;
}

function describeWhen(w) {
  const day = w.date ? w.date.slice(0, 10) : "?";
  const sha = w.commit ? w.commit.slice(0, 7) : "";
  switch (w.kind) {
    case "drifted": return `false since ${sha} (${day}, ${w.author}: “${w.subject}”): ${w.factsBefore || "?"} → ${w.factsAfter || "?"}; stale ${w.staleDays} days`;
    case "edited-wrong": return `became false when edited in ${sha} (${day}, ${w.author}: “${w.subject}”)`;
    case "born-wrong": return `false from the moment it was written in ${sha} (${day}, ${w.author}: “${w.subject}”)`;
    default: return "false since before the history window (raise --max)";
  }
}
