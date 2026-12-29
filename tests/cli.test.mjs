import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { writeProject, DRIFT, cleanup, repoWithHistory, git } from "./helpers/project.mjs";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "kintsugi.mjs");
const run = (args, cwd) => spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
const dirs = [];
after(() => dirs.forEach(cleanup));

test("check: exit codes and formats", () => {
  const dir = writeProject(DRIFT); dirs.push(dir);
  const r = run(["check", dir]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /Says 30 minutes, but SESSION_TTL_MS is 15 min/);
  assert.equal(run(["check", dir, "--fail-on", "never"]).status, 0);
  const j = JSON.parse(run(["check", dir, "--format", "json"]).stdout);
  assert.equal(j.cracks, 8);
  assert.ok(j.truth > 0 && j.truth < 1);
  const gh = run(["check", dir, "--format", "github"]).stdout;
  assert.match(gh, /^::error file=README\.md,line=3,title=kintsugi contradicted::/m);
  const sarif = JSON.parse(run(["check", dir, "--format", "sarif"]).stdout);
  assert.equal(sarif.runs[0].results.length, 8);
});

test("fix --write repairs the files, then check passes", () => {
  const dir = writeProject({ ...DRIFT, ".github/workflows/ci.yml": "jobs:\n  t:\n    strategy:\n      matrix:\n        node-version: [22, 24]\n" }); dirs.push(dir);
  const dry = run(["fix", dir]);
  assert.match(dry.stdout, /dry run/);
  assert.equal(readFileSync(join(dir, "README.md"), "utf8"), DRIFT["README.md"]);
  run(["fix", dir, "--write"]);
  assert.match(readFileSync(join(dir, "README.md"), "utf8"), /15 minutes of inactivity/);
  const r = run(["check", dir]);
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /no cracks found/);
});

test("why, coverage, gaps, pack, graph, report", () => {
  const dir = writeProject(DRIFT); dirs.push(dir);
  assert.match(run(["why", "README.md:3", dir]).stdout, /SESSION_TTL_MS = 15 min/);
  assert.match(run(["coverage", dir]).stdout, /% of quantitative sentences are machine-checked/);
  const pack = JSON.parse(run(["pack", "session timeout", dir]).stdout);
  assert.ok(pack.statements.length >= 1);
  assert.ok(pack.untrusted.some((u) => u.says === "30 minutes"));
  const g = JSON.parse(run(["graph", dir]).stdout);
  assert.ok(g.edges.some((e) => e.quantities.includes("SESSION_TTL_MS")));
  run(["report", dir, "--out", join(dir, ".kintsugi/report.json")]);
  assert.ok(existsSync(join(dir, ".kintsugi/report.json")));
  assert.equal(run(["nonsense-command"]).status, 2);
  assert.equal(run(["why", "nope"]).status, 2);
});

test("history and hook install on a git repo", () => {
  const dir = repoWithHistory([
    { date: "2025-01-01T00:00:00Z", message: "init", files: { "a.py": "MAX_RETRIES = 3\n", "README.md": "We retry at most 3 times.\n" } },
    { date: "2025-02-01T00:00:00Z", message: "bump retries", files: { "a.py": "MAX_RETRIES = 4\n" } },
  ]); dirs.push(dir);
  const h = run(["history", dir]);
  assert.match(h.stdout, /bump retries/);
  assert.match(h.stdout, /MAX_RETRIES=3@a\.py → MAX_RETRIES=4@a\.py/);
  const hl = run(["halflife", dir, "--json"]);
  assert.equal(JSON.parse(hl.stdout).deaths, 1);
  const i = run(["hook", "install", dir]);
  assert.match(i.stdout, /installed/);
  assert.match(readFileSync(join(dir, ".git/hooks/pre-commit"), "utf8"), /kintsugi check --staged/);
  assert.match(run(["hook", "install", dir]).stdout, /already installed/);
});

test("staged check only reports cracks the commit would add", () => {
  const dir = repoWithHistory([{ date: "2025-01-01T00:00:00Z", message: "init", files: { "a.py": "MAX_RETRIES = 3\n", "README.md": "We retry at most 9 times.\n" } }]); dirs.push(dir);
  assert.equal(run(["check", dir, "--staged"]).status, 0, "the old crack is not new");
  writeProject({ "docs/x.md": "The client will retry at most 7 times.\n" }, dir);
  git(dir, "add", "docs/x.md");
  const r = run(["check", dir, "--staged"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /docs\/x\.md/);
  assert.doesNotMatch(r.stdout, /README/);
});

test("kintsugi's own repository has no cracks", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const r = run(["check", root, "--fail-on", "warning"]);
  assert.equal(r.status, 0, r.stdout);
});

test("demand: phantom names and expectation debt from a model benchmark report", () => {
  const dir = writeProject({ "models.json": JSON.stringify({ phantoms: [{ name: "retryJitterMs", models: 2, mentions: 5, score: 4 }], debt: [{ qkey: "ttl+session", name: "SESSION_TTL", models: 2, wrong: 2, total: 2, wrongRate: 1, consensus: 1, consensusValue: "30 minutes", debt: 1 }, { qkey: "x", name: "X", wrong: 0, total: 2, consensus: 0, debt: 0 }] }) });
  dirs.push(dir);
  const r = run(["demand", join(dir, "models.json")]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /retryJitterMs\s+2 models, 5 mentions/);
  assert.match(r.stdout, /SESSION_TTL\s+2 of 2 wrong, 100% agree on 30 minutes; debt 1\.00/);
  assert.doesNotMatch(r.stdout, /\bX\b  /, "a value nobody gets wrong is no debt");
  const j = JSON.parse(run(["demand", join(dir, "models.json"), "--json"]).stdout);
  assert.equal(j.debt.length, 1);
  assert.equal(run(["demand", join(dir, "missing.json")]).status, 2);
});

test("regressions stays behind --experimental until it is shown to work", () => {
  const dir = repoWithHistory([{ date: "2024-01-01T00:00:00Z", message: "init", files: { "a.py": "MAX_RETRIES = 3\n", "README.md": "We retry at most 3 times.\n" } }]); dirs.push(dir);
  const no = run(["regressions", dir]);
  assert.equal(no.status, 2);
  assert.match(no.stderr + no.stdout, /experimental/);
  assert.equal(run(["regressions", dir, "--experimental"]).status, 0);
});

test("heal --no-ledger keeps no fracture memory and inoculates nobody (for clean measurements)", async () => {
  const { createServer } = await import("node:http");
  const { spawn } = await import("node:child_process");
  const dir = repoWithHistory([{ date: "2024-01-01T00:00:00Z", message: "init", files: { "src/a.ts": "export const SESSION_TTL_SECONDS = 900;\n" } }]); dirs.push(dir);
  const seen = [];
  const up = createServer(async (req, res) => { let b = ""; for await (const c of req) b += c; seen.push(JSON.parse(b)); res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "The session TTL is 30 minutes." } }] })); });
  await new Promise((ok) => up.listen(0, "127.0.0.1", ok));
  const port = 18000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [BIN, "heal", dir, "--upstream", `http://127.0.0.1:${up.address().port}`, "--protocol", "chat", "--no-ledger", "--no-history", "--port", String(port)], { stdio: "ignore" });
  try {
    for (let i = 0; i < 50; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/kintsugi/health`)).ok) break; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 100)); }
    for (let k = 0; k < 2; k++) {
      const r = await (await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "m", messages: [{ role: "user", content: "What is the session TTL?" }] }) })).json();
      assert.equal(r.kintsugi.seams.length, 1, "still mends");
    }
    assert.ok(!existsSync(join(dir, ".git", "kintsugi", "ledger.json")), "no ledger written");
    assert.equal(seen[1].messages.length, 1, "the second request carries no inoculation note");
  } finally { child.kill(); up.close(); }
});

test("review 3: --flag=false means false", () => {
  const dir = repoWithHistory([{ date: "2024-01-01T00:00:00Z", message: "init", files: { "a.py": "MAX_RETRIES = 3\n" } }]); dirs.push(dir);
  assert.equal(run(["regressions", dir, "--experimental=false"]).status, 2);
  assert.equal(run(["regressions", dir, "--experimental=true"]).status, 0);
});
