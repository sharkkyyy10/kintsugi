// The healing layer: mend, crack anatomy, knowers, world-speed memory, reverse repair, demand, proxy.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { repoWithHistory, writeProject, cleanup, DRIFT } from "./helpers/project.mjs";
import { Workspace } from "../node/workspace.mjs";
import { chronofold, factHistory } from "../node/history.mjs";
import { probableRegressions } from "../node/reverse.mjs";
import { Ledger } from "../node/ledger.mjs";
import { createHealer, takeSentences, inoculation, repeatsOfMended } from "../node/proxy.mjs";
import { mend, knownIdentifiersOf, phantoms } from "../core/mend.mjs";
import { effectiveDate, agentDelta, snapshotSeen, memoryTrust, recheckOrder, survivalFromCurves } from "../core/knowers.mjs";
import { phantomDemand, expectationDebt } from "../core/demand.mjs";
import { extractFile } from "../core/extract.mjs";
import { analyze } from "../core/engine.mjs";

const D = (s) => `${s}T10:00:00+00:00`;
const repo = repoWithHistory([
  { date: D("2025-01-01"), message: "init", files: { "src/auth.ts": "export const SESSION_TTL_MS = 30 * 60 * 1000;\nexport const MAX_RETRIES = 3;\nexport const MAX_UPLOAD_SIZE = \"5MB\";\n", "README.md": "# App\n\nSessions expire after 30 minutes. The client will retry at most 3 times.\n" } },
  { date: D("2025-03-01"), message: "shorter sessions", files: { "src/auth.ts": "export const SESSION_TTL_MS = 15 * 60 * 1000;\nexport const MAX_RETRIES = 3;\nexport const MAX_UPLOAD_SIZE = \"5MB\";\n", "README.md": "# App\n\nSessions expire after 15 minutes. The client will retry at most 3 times.\n" } },
  { date: D("2025-09-01"), message: "Refactor auth module layout", files: { "src/auth.ts": "export const SESSION_TTL_MS = 15 * 60 * 1000;\nexport const MAX_RETRIES = 1;\nexport const MAX_UPLOAD_SIZE = \"5MB\";\n" } },
]);
after(() => cleanup(repo));
const ws = new Workspace(repo).load();
const tl = chronofold(repo);
const history = factHistory(tl);
const known = knownIdentifiersOf([...ws.texts()].map(([path, text]) => ({ path, text })));

test("mend: fossil, confusion and fabrication, in gold, with evidence", () => {
  const answer = "The session TTL is 30 minutes. Uploads are limited to 3 retries? No: uploads are limited to 15 minutes. The client retries at most 7 times. Set `sessionRefreshWindow` to tune it.";
  const r = mend(ws.extracted(), answer, { history, known, blobs: ws.blobs() });
  const by = Object.fromEntries(r.seams.map((s) => [s.said, s]));
  assert.equal(by["30 minutes"].truth, "15 minutes");
  assert.equal(by["30 minutes"].anatomy.type, "fossil");
  assert.equal(by["30 minutes"].anatomy.trueUntil.subject, "shorter sessions");
  assert.ok(by["30 minutes"].evidence[0].blob, "evidence carries the git blob");
  assert.equal(by["7"].anatomy.type, "fabrication");
  assert.match(r.gold, /~~30 minutes~~ \*\*15 minutes\*\*/);
  assert.match(r.gold, /Mended by Kintsugi/);
  assert.deepEqual(r.phantoms.map((p) => p.name), ["sessionRefreshWindow"]);
  assert.ok(r.checked >= 2);
});

test("mend: confusion names the quantity the value really belongs to", () => {
  const files = { "src/net.ts": "export const CONNECT_TIMEOUT_MS = 5000;\nexport const IDLE_TIMEOUT_MS = 60000;\n" };
  const base = Object.entries(files).map(([path, text]) => extractFile({ path, text }));
  const r = mend(base, "The connect timeout is 60 seconds.");
  assert.equal(r.seams.length, 1);
  assert.equal(r.seams[0].truth, "5 seconds");
  assert.equal(r.seams[0].anatomy.type, "confusion");
  assert.equal(r.seams[0].anatomy.with, "IDLE_TIMEOUT_MS");
});

test("mend never lets an answer vote: docs keep their verdicts", () => {
  const before = ws.analyze();
  const r = mend(ws.extracted(), "Sessions expire after 99 minutes.");
  assert.equal(r.seams.length, 1);
  const after = ws.analyze();
  assert.equal(after.diagnostics.length, before.diagnostics.length);
});

test("effective date: the moment that explains the most answers (exact)", () => {
  const ex = extractFile({ path: "@a.md", text: "Sessions expire after 30 minutes. The client retries at most 3 times.", as: "answer" });
  const claims = analyze([...ws.extracted(), ex]).claims.filter((c) => c.path === "@a.md" && c.qkey);
  const d = effectiveDate(claims, history, Date.parse(D("2026-01-01")));
  assert.equal(d.explained, 2);
  assert.ok(d.from >= Date.parse(D("2025-01-01")) - 1 && d.to <= Date.parse(D("2025-03-01")), "knows the project as of Jan–Mar 2025");
  assert.equal(d.fossils, 2);
  const now = extractFile({ path: "@b.md", text: "Sessions expire after 15 minutes. The client retries at most 1 time.", as: "answer" });
  const c2 = analyze([...ws.extracted(), now]).claims.filter((c) => c.path === "@b.md" && c.qkey);
  const d2 = effectiveDate(c2, history, Date.parse(D("2026-01-01")));
  assert.ok(d2.from >= Date.parse(D("2025-09-01")), "an up-to-date answer dates to the latest change");
});

test("agent delta: only what changed since the agent last looked", () => {
  const old = { blobs: new Map([["src/a.ts", "b1"]]), extracted: [extractFile({ path: "src/a.ts", text: "export const MAX_RETRIES = 3;\nexport const PORT = 8080;\n" })] };
  const seen = snapshotSeen(["src/a.ts"], old);
  const cur = { blobs: new Map([["src/a.ts", "b2"]]), extracted: [extractFile({ path: "src/a.ts", text: "export const MAX_RETRIES = 5;\nexport const PORT = 8080;\nexport const IDLE_TIMEOUT_SECONDS = 30;\n" })] };
  const delta = agentDelta(seen, cur);
  assert.deepEqual(delta.map((d) => `${d.key}:${d.was}->${d.now}`).sort(), ["IDLE_TIMEOUT_SECONDS:null->30 s", "MAX_RETRIES:3->5"]);
  assert.deepEqual(agentDelta(seen, old), [], "nothing changed, nothing to send");
});

test("world-speed memory: certain by hash, dead by evidence, decaying by measured survival", () => {
  const cur = { blobs: new Map([["src/a.ts", "b2"]]), extracted: [extractFile({ path: "src/a.ts", text: "export const MAX_RETRIES = 5;\n" })] };
  const surv = survivalFromCurves({ version: [{ t: 0, s: 1 }, { t: 30, s: 0.5 }], any: [{ t: 0, s: 1 }, { t: 3650, s: 0.9 }] });
  const now = Date.parse(D("2026-01-01"));
  assert.equal(memoryTrust({ key: "MAX_RETRIES", value: "5", source: { path: "src/a.ts", blob: "b2" } }, cur, surv, now).state, "certain");
  const dead = memoryTrust({ key: "MAX_RETRIES", value: "3", source: { path: "src/a.ts", blob: "b1" } }, cur, surv, now);
  assert.equal(dead.state, "dead");
  assert.equal(dead.now, "5");
  const v = memoryTrust({ key: "node", value: "18", category: "version", source: null, checkedAt: now - 40 * 86400000 }, cur, surv, now);
  assert.equal(v.state, "decaying");
  assert.equal(v.trust, 0.5);
  const port = memoryTrust({ key: "port", value: "8080", category: "number", source: null, checkedAt: now - 40 * 86400000 }, cur, surv, now);
  assert.equal(port.trust, 1, "facts that rarely change do not fade");
  const order = recheckOrder([{ id: "a" }, { id: "b", importance: 3 }], [{ trust: 0.5 }, { trust: 0.9 }]);
  assert.deepEqual(order.map((x) => x.id), ["a", "b"]);
});

test("reverse repair: a silent change against long-standing docs is a probable regression", () => {
  const r = ws.analyze();
  const regs = probableRegressions(history, r, { minStableDays: 90 });
  assert.equal(regs.length, 1);
  assert.equal(regs[0].name, "MAX_RETRIES");
  assert.equal(regs[0].was, "3");
  assert.equal(regs[0].now, "1");
  assert.equal(regs[0].changedIn.subject, "Refactor auth module layout");
  assert.equal(regs[0].fix.newText, "3");
  assert.ok(regs[0].witnesses.some((w) => w.path === "README.md"));
  // the session change was announced ("shorter sessions" does not name it, but the docs moved with it): no witnesses, no flag
  assert.equal(regs.some((g) => g.name === "SESSION_TTL_MS"), false);
});

test("reverse repair respects announced changes", () => {
  const dir = repoWithHistory([
    { date: D("2024-01-01"), message: "init", files: { "a.py": "MAX_RETRIES = 3\n", "README.md": "We retry at most 3 times.\n" } },
    { date: D("2025-01-01"), message: "Lower MAX_RETRIES to 1 after the outage", files: { "a.py": "MAX_RETRIES = 1\n" } },
  ]);
  try {
    const h = factHistory(chronofold(dir));
    assert.deepEqual(probableRegressions(h, new Workspace(dir).load().analyze()), []);
  } finally { cleanup(dir); }
});

test("phantom demand and expectation debt", () => {
  const pd = phantomDemand([{ model: "a", phantoms: [{ name: "retryJitter", count: 2 }] }, { model: "b", phantoms: [{ name: "retryJitter", count: 1 }, { name: "x_y", count: 1 }] }]);
  assert.equal(pd[0].name, "retryJitter");
  assert.equal(pd[0].models, 2);
  const debt = expectationDebt([
    { model: "a", qkey: "t", name: "TIMEOUT", correct: false, said: "30 s" }, { model: "b", qkey: "t", name: "TIMEOUT", correct: false, said: "30 s" },
    { model: "c", qkey: "t", name: "TIMEOUT", correct: true, said: "3 s" }, { model: "a", qkey: "p", name: "PORT", correct: true, said: "80" },
  ]);
  assert.equal(debt[0].name, "TIMEOUT");
  assert.ok(Math.abs(debt[0].debt - 2 / 3) < 1e-9);
  assert.equal(debt[0].consensusValue, "30 s");
});

test("sentence splitter keeps abbreviations and decimals", () => {
  assert.deepEqual(takeSentences("It is 1.5 s, e.g. now. Next! Rest"), [["It is 1.5 s, e.g. now. ", "Next! "], "Rest"]);
});

// ------------------------------------------------------------ proxy against mock upstreams

function mockUpstream(kind) {
  const seen = [];
  const headers = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    seen.push(body);
    headers.push(req.headers);
    const last = body.messages[body.messages.length - 1];
    const prefilled = last.role === "assistant";
    const unit = prefilled && /15 minutes/.test(last.content) ? "15 minutes" : "30 minutes";
    const text = prefilled ? ` That is why you are signed out after ${unit} of inactivity.` : `Sessions expire after 30 minutes. That is why you are signed out after 30 minutes of inactivity.`;
    if (!body.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(kind === "chat" ? { id: "x", choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }] } : { id: "x", type: "message", role: "assistant", content: [{ type: "text", text }], stop_reason: "end_turn" }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const pieces = text.match(/.{1,7}/gs);
    if (kind === "messages") res.write(`event: message_start\ndata: ${JSON.stringify({ type: "message_start", message: { id: "m" } })}\n\n`);
    for (const p of pieces) {
      if (kind === "chat") res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: p } }] })}\n\n`);
      else res.write(`event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: p } })}\n\n`);
      await new Promise((r) => setTimeout(r, 2));
    }
    if (kind === "chat") { res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`); res.write("data: [DONE]\n\n"); }
    else res.write(`event: message_delta\ndata: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" } })}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n`);
    res.end();
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ server, seen, headers, url: `http://127.0.0.1:${server.address().port}` })));
}

async function readStream(res, kind) {
  const text = await res.text();
  let out = "";
  for (const block of text.split("\n\n")) {
    const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
    if (!data || data === "[DONE]") continue;
    const j = JSON.parse(data);
    if (kind === "chat" && j.choices && j.choices[0].delta && j.choices[0].delta.content) out += j.choices[0].delta.content;
    if (kind === "messages" && j.type === "content_block_delta") out += j.delta.text;
  }
  return { out, raw: text };
}

const projectDir = writeProject(DRIFT);
after(() => cleanup(projectDir));
const pws = new Workspace(projectDir).load();

async function healer(kind, prefill, ledgerFile) {
  const up = await mockUpstream(kind);
  const ledger = new Ledger(ledgerFile);
  const server = createHealer({ base: pws.extracted(), blobs: pws.blobs(), upstream: up.url, provider: kind, prefill, ledger });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { up, server, ledger, url: `http://127.0.0.1:${server.address().port}` };
}

test("proxy (chat protocol, no prefill): heals in flight, gold in the stream, a snowball survives", async () => {
  const h = await healer("chat", "none", join(projectDir, "l1.json"));
  try {
    const res = await fetch(`${h.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer test-key" }, body: JSON.stringify({ model: "m1", stream: true, messages: [{ role: "user", content: "How long do sessions last?" }] }) });
    const { out, raw } = await readStream(res, "chat");
    assert.match(out, /~~30 minutes~~ \*\*15 minutes\*\*/);
    assert.match(out, /signed out after 30 minutes/, "without splicing, the model's follow-on sentence keeps the error");
    assert.match(raw, /: kintsugi \{"seams":1,"splices":0\}/);
    assert.equal(h.server.kintsugi.seams, 1);
  } finally { h.server.close(); h.up.server.close(); }
});

test("proxy (messages protocol, prefill): splice and resume stops the snowball; inoculation next time", async () => {
  const h = await healer("messages", "messages", join(projectDir, "l2.json"));
  try {
    const ask = (content) => fetch(`${h.url}/v1/messages`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": "k", "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: "m2", max_tokens: 200, stream: true, messages: [{ role: "user", content }] }) });
    const { out } = await readStream(await ask("How long do sessions last?"), "messages");
    assert.match(out, /~~30 minutes~~ \*\*15 minutes\*\*/);
    assert.match(out, /signed out after 15 minutes/, "the model continued from the repaired text");
    assert.doesNotMatch(out, /signed out after 30 minutes/);
    assert.equal(h.up.seen.length, 2, "one splice: a second upstream call with the repaired partial answer");
    assert.equal(h.server.kintsugi.repeatsAfterSplice, 0, "after the splice, no sentence says the mended value again");
    assert.equal(h.server.kintsugi.splicedResponses, 1);
    assert.equal(h.up.seen[1].messages.at(-1).role, "assistant");
    assert.match(h.up.seen[1].messages.at(-1).content, /Sessions expire after 15 minutes\.$/);
    assert.match(h.up.seen[1].system || "", /Verified facts about this project \(from its source\):\n.*= 15 minutes/, "the resumed request also states the repaired fact, so it is not said again");
    assert.equal(h.ledger.fracturesFor("m2").length, 1, "the crack is remembered for this model");
    await readStream(await ask("Remind me: what is the session lifetime?"), "messages");
    assert.match(h.up.seen[2].system, /SESSION_TTL_MS = 15 minutes \(src\/auth\.ts:2\)/, "inoculated with exactly one verified fact");
    assert.equal(h.server.kintsugi.inoculations, 1);
    assert.equal(h.up.headers.at(-1)["anthropic-version"], "2023-06-01", "client headers reach the upstream untouched");
  } finally { h.server.close(); h.up.server.close(); }
});

test("proxy: non-streaming answers carry their seams; vLLM-style prefill flags; keys never logged", async () => {
  const h = await healer("chat", "vllm", join(projectDir, "l3.json"));
  try {
    const res = await fetch(`${h.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer secret-123" }, body: JSON.stringify({ model: "m3", messages: [{ role: "user", content: "sessions?" }] }) });
    const j = await res.json();
    assert.match(j.choices[0].message.content, /\*\*15 minutes\*\*/);
    assert.equal(j.kintsugi.seams[0].truth, "15 minutes");
    const s = await fetch(`${h.url}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer secret-123" }, body: JSON.stringify({ model: "m3", stream: true, messages: [{ role: "user", content: "sessions?" }] }) });
    const { out } = await readStream(s, "chat");
    assert.match(out, /signed out after 15 minutes/);
    const spliced = h.up.seen.find((b) => b.continue_final_message);
    assert.ok(spliced && spliced.add_generation_prompt === false);
    const stats = await (await fetch(`${h.url}/kintsugi/stats`)).text();
    assert.doesNotMatch(stats, /secret-123/);
    const timing = JSON.parse(stats).timing; // P11: time spent healing each checked sentence
    assert.ok(timing.n > 0 && typeof timing.p50 === "number" && typeof timing.p95 === "number" && timing.p95 >= timing.p50 && timing.p50 >= 0, JSON.stringify(timing));
    assert.doesNotMatch(JSON.stringify(h.ledger.data), /secret-123/);
  } finally { h.server.close(); h.up.server.close(); }
});

test("inoculation only for facts the prompt touches", () => {
  const ledger = new Ledger(join(projectDir, "l4.json"));
  ledger.fracture("m", { qkey: "q", quantity: "SESSION_TTL_MS", said: "30 minutes", truth: "15 minutes", evidence: [{ path: "a", line: 1 }], anatomy: { type: "fossil" } });
  assert.equal(inoculation(ledger, "m", "how do I deploy?"), null);
  assert.match(inoculation(ledger, "m", "what is the session ttl?"), /SESSION_TTL_MS = 15 minutes/);
  assert.equal(inoculation(ledger, "other-model", "session ttl"), null);
});

test("reverse repair ignores release commits and runtime minimums", () => {
  const dir = repoWithHistory([
    { date: D("2024-01-01"), message: "init", files: { "a.py": "MAX_RETRIES = 3\n", "pyproject.toml": "[project]\nrequires-python = \">=3.9\"\n", "README.md": "Requires Python 3.9 or later. We retry at most 3 times.\n" } },
    { date: D("2025-01-01"), message: "Version 2.0", files: { "a.py": "MAX_RETRIES = 1\n", "pyproject.toml": "[project]\nrequires-python = \">=3.10\"\n" } },
  ]);
  try {
    const h = factHistory(chronofold(dir));
    assert.deepEqual(probableRegressions(h, new Workspace(dir).load().analyze()), []);
  } finally { cleanup(dir); }
});

test("memory kill test: replay runs and the world-speed policy uses free certainty", async () => {
  const { replay } = await import("../bench/memory.mjs");
  const r = replay(tl, { budget: 0.1, samples: 200 });
  assert.ok(r.asks > 50);
  assert.ok(r.stale.world <= r.staleIfNever);
  assert.ok(r.stale.world <= r.stale.decay && r.stale.world <= r.stale.ttl, "on this history, provenance beats age-based guessing");
});

test("memory replay keeps to the listed repositories, so a larger corpus does not move the recorded numbers", async () => {
  const { run } = await import("../bench/memory.mjs");
  const { mkdtempSync, symlinkSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const steps = [0, 1, 2, 3].map((k) => ({ date: `202${k}-01-01T00:00:00Z`, message: `v${k}`, files: { "a.py": `SESSION_TTL_SECONDS = ${900 + k * 300}\n`, "README.md": "Sessions last 15 minutes.\n" } }));
  const a = repoWithHistory(steps), b = repoWithHistory(steps), corpus = mkdtempSync(join(tmpdir(), "kintsugi-corpus-"));
  try {
    symlinkSync(a, join(corpus, "a")); symlinkSync(b, join(corpus, "b"));
    const one = run(corpus, { budget: 0.1, samples: 50, repos: ["a"] }), both = run(corpus, { budget: 0.1, samples: 50 });
    assert.deepEqual(one.rows.map((r) => r.repo), ["a"]);
    assert.deepEqual(both.rows.map((r) => r.repo), ["a", "b"]);
  } finally { for (const d of [a, b, corpus]) cleanup(d); }
});

test("vendor names are accepted as aliases for the two wire shapes", async () => {
  const { PROTOCOL_ALIASES } = await import("../node/cli.mjs");
  for (const v of ["openai", "ollama", "vllm", "llama.cpp", "openrouter", "chat"]) assert.equal(PROTOCOL_ALIASES[v], "chat", v);
  for (const v of ["anthropic", "messages"]) assert.equal(PROTOCOL_ALIASES[v], "messages", v);
});

test("a dotted path whose every part exists in the project is not a phantom (node-redis, kombu)", () => {
  const known = knownIdentifiersOf([{ path: "lib/config.ts", text: "export const MULTI_DB_DEFAULTS = { gracePeriod: 60_000, healthCheck: { numProbes: 3 } };\n" }, { path: "sqs.py", text: "broker_transport_options = {'wait_time_seconds': 10}\n" }]);
  const p = phantoms("Set `MULTI_DB_DEFAULTS.gracePeriod`, `MULTI_DB_DEFAULTS.healthCheck.numProbes` and `broker_transport_options.wait_time_seconds`, or `MULTI_DB_DEFAULTS.warmupDelay`.", known);
  assert.deepEqual(p.map((x) => x.name), ["MULTI_DB_DEFAULTS.warmupDelay"]);
});

test("a mended value said again later in the same answer is counted (per answer, not per session)", () => {
  assert.equal(repeatsOfMended([{ quantity: "ttl", said: "30 minutes", spliced: true }, { quantity: "ttl", said: "30 minutes" }, { quantity: "ttl", said: "20 minutes" }, { quantity: "port", said: "30 minutes" }]), 1);
  assert.equal(repeatsOfMended([{ quantity: "ttl", said: "30 minutes" }, { quantity: "ttl", said: "30 minutes" }]), 0, "without a splice nothing was mended in the model's context");
});
