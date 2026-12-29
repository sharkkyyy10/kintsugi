// The model benchmark end to end, against a scripted local model server.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoWithHistory, cleanup } from "./helpers/project.mjs";
import { run, grade, parseModels, questions } from "../bench/models.mjs";
import { Workspace } from "../node/workspace.mjs";

const D = (s) => `${s}T10:00:00+00:00`;
const corpus = mkdtempSync(join(tmpdir(), "kintsugi-corpus-"));
const repo = repoWithHistory([
  { date: D("2024-01-01"), message: "init", files: { "src/config.ts": "export const SESSION_TTL_MINUTES = 30;\nexport const MAX_UPLOAD_SIZE = \"10MB\";\nexport const REQUEST_TIMEOUT_SECONDS = 20;\n", "README.md": "Sessions last 30 minutes. Uploads are limited to 10 MB.\n" } },
  { date: D("2025-06-01"), message: "tighten limits", files: { "src/config.ts": "export const SESSION_TTL_MINUTES = 15;\nexport const MAX_UPLOAD_SIZE = \"5MB\";\nexport const REQUEST_TIMEOUT_SECONDS = 20;\n", "README.md": "Sessions last 15 minutes. Uploads are limited to 5 MB.\n" } },
]);
// move the repo into the corpus folder under a stable name
import { renameSync } from "node:fs";
renameSync(repo, join(corpus, "demo"));
after(() => cleanup(corpus));

function scriptedModel(policy) {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const p = body.messages[0].content;
    const text = policy(p);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: text } }], usage: { prompt_tokens: 20, completion_tokens: 12 } }));
  });
  return new Promise((r) => server.listen(0, "127.0.0.1", () => r({ server, url: `http://127.0.0.1:${server.address().port}/v1` })));
}

test("grading is independent of the engine's binding", () => {
  const q = { kind: "time", truth: { lo: 900, hi: 900, kind: "time" } };
  assert.equal(grade("It is 15 minutes.", q).correct, true);
  assert.equal(grade("It is 900 seconds.", q).correct, true);
  assert.equal(grade("It is 30 minutes.", q).correct, false);
  assert.equal(grade("I don't know.", q).answered, false);
  assert.equal(grade("It is ~~30 minutes~~ **15 minutes**.", q).correct, true, "struck figures do not count");
  assert.deepEqual(parseModels("a=http://x/v1#m1,b=http://y/v1#m2").map((m) => m.model), ["m1", "m2"]);
  assert.deepEqual(parseModels("c=http://z/v1#q:latest?reasoning_effort=none")[0], { name: "c", url: "http://z/v1", model: "q:latest", extra: { reasoning_effort: "none" } });
});

test("benchmark: stale model is dated, fossils counted, healing measured", async () => {
  const stale = await scriptedModel((p) => (/session/i.test(p) ? "The session TTL is 30 minutes." : /upload/i.test(p) ? "The maximum upload size is 10 MB." : /request timeout/i.test(p) ? "The request timeout is 60 seconds. You can also set `requestTimeoutJitter`." : "I am not sure."));
  const fresh = await scriptedModel((p) => (/session/i.test(p) ? "It is 15 minutes." : /upload/i.test(p) ? "5 MB." : /request timeout/i.test(p) ? "20 seconds." : "Unknown."));
  try {
    const qs = questions(new Workspace(join(corpus, "demo")).load().analyze(), "demo");
    assert.ok(qs.length >= 3, "questions generated from the code");
    const out = join(corpus, "out");
    const report = await run({ corpus, models: [{ name: "stale", url: stale.url, model: "s" }, { name: "fresh", url: fresh.url, model: "f" }], out, cutoffs: { stale: "2026-01-01" } });
    const s = report.models.find((m) => m.name === "stale"), f = report.models.find((m) => m.name === "fresh");
    assert.equal(f.rawAccuracy, 1);
    assert.equal(s.rawCorrect, 0);
    assert.equal(s.healedCorrect, 3, "every wrong answer about a known value is healed");
    assert.equal(s.fossil, 2, "two answers were true before 'tighten limits'");
    assert.equal(s.fabrication, 1, "60 seconds was never true");
    const d = s.dates[0];
    assert.ok(d.to <= Date.parse(D("2025-06-01")), "the stale model knows the project as of before June 2025");
    assert.ok(d.predicts.accuracy >= d.cutoffPredicts.accuracy, "the measured date predicts errors at least as well as the published cutoff");
    assert.equal(report.phantoms[0].name, "requestTimeoutJitter");
    assert.ok(report.debt.length >= 1);
    assert.match(readFileSync(join(out, "models.md"), "utf8"), /\| stale \| 3 \| 0%/);
    assert.equal(s.tokensIn, 60);
  } finally { stale.server.close(); fresh.server.close(); }
});

test("model client can read an event stream, so splicing proxies are measured as chat clients use them", async () => {
  const { createServer } = await import("node:http");
  const srv = createServer((req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); for (const t of ["The TTL ", "is 15 minutes."]) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`); res.end("data: [DONE]\n\n"); });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  try {
    const [m] = parseModels(`s=http://127.0.0.1:${srv.address().port}/v1#x?stream=true`);
    assert.equal(m.extra.stream, true);
    const { ask } = await import("../bench/models.mjs");
    assert.equal((await ask(m, "q")).text, "The TTL is 15 minutes.");
  } finally { srv.close(); }
});

test("review 3: event streams with CRLF, a last event without a blank line, and error events", async () => {
  const { createServer } = await import("node:http");
  const { ask } = await import("../bench/models.mjs");
  const bodies = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: "4" } }] })}\r\n\r\ndata: ${JSON.stringify({ choices: [{ delta: { content: "2" } }] })}`,
    `data: ${JSON.stringify({ error: { message: "model not found" } })}\n\n`,
  ];
  let k = 0;
  const srv = createServer((req, res) => { res.writeHead(200, { "content-type": "text/event-stream" }); res.end(bodies[k++]); });
  await new Promise((ok) => srv.listen(0, "127.0.0.1", ok));
  try {
    const [m] = parseModels(`s=http://127.0.0.1:${srv.address().port}/v1#x?stream=true`);
    assert.equal((await ask(m, "q")).text, "42");
    await assert.rejects(ask(m, "q"), /model not found/);
  } finally { srv.close(); }
});
