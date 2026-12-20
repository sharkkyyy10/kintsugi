import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { repoWithHistory, DRIFT, cleanup, git } from "./helpers/project.mjs";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "kintsugi.mjs");
const dir = repoWithHistory([{ date: "2025-01-01T00:00:00Z", message: "init", files: DRIFT }]);
after(() => cleanup(dir));

test("MCP server: tools, verified context with re-checkable evidence", async () => {
  const p = spawn(process.execPath, [BIN, "mcp"], { cwd: dir });
  let buf = "";
  const pending = new Map();
  p.stdout.setEncoding("utf8");
  p.stdout.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) { const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1); pending.get(m.id)?.(m); }
  });
  let id = 0;
  const call = (method, params) => new Promise((resolve) => { const k = ++id; pending.set(k, resolve); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: k, method, params }) + "\n"); });
  const init = await call("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
  assert.equal(init.result.serverInfo.name, "kintsugi");
  p.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  const list = await call("tools/list", {});
  assert.deepEqual(list.result.tools.map((t) => t.name).sort(), ["kintsugi_check", "kintsugi_context", "kintsugi_history", "kintsugi_mend", "kintsugi_since", "kintsugi_why"]);
  const m = await call("tools/call", { name: "kintsugi_mend", arguments: { answer: "Sessions last 30 minutes.", model: "t" } });
  assert.equal(m.result.structuredContent.seams[0].truth, "15 minutes");
  assert.match(m.result.structuredContent.gold, /~~30 minutes~~ \*\*15 minutes\*\*/);
  const s1 = await call("tools/call", { name: "kintsugi_since", arguments: { agent: "a1", paths: ["src/auth.ts"] } });
  assert.deepEqual(s1.result.structuredContent.firstTime, ["src/auth.ts"]);
  (await import("node:fs")).writeFileSync(join(dir, "src/auth.ts"), DRIFT["src/auth.ts"].replace("MAX_RETRIES = 3", "MAX_RETRIES = 9"));
  const s2 = await call("tools/call", { name: "kintsugi_since", arguments: { agent: "a1", paths: ["src/auth.ts"] } });
  assert.deepEqual(s2.result.structuredContent.changes.map((c) => `${c.key}:${c.was}->${c.now}`), ["MAX_RETRIES:3->9"]);
  const s3 = await call("tools/call", { name: "kintsugi_since", arguments: { agent: "a1", paths: ["src/auth.ts"] } });
  assert.equal(s3.result.structuredContent.changes.length, 0, "seen now: nothing new");
  (await import("node:fs")).writeFileSync(join(dir, "src/auth.ts"), DRIFT["src/auth.ts"]);
  const ctx = await call("tools/call", { name: "kintsugi_context", arguments: { query: "session ttl upload size" } });
  const pack = ctx.result.structuredContent;
  assert.ok(pack.statements.length >= 2);
  // every statement's evidence can be re-verified from git alone
  for (const st of pack.statements) {
    const ev = st.evidence[0];
    const content = git(dir, "cat-file", "-p", ev.blob);
    assert.ok(ev.end > ev.start && content.length >= ev.end, `evidence span inside blob for ${st.quantity}`);
  }
  // no two statements about the same quantity
  assert.equal(new Set(pack.statements.map((s) => s.quantity)).size, pack.statements.length);
  assert.ok(pack.untrusted.some((u) => /30 minutes/.test(u.says)));
  const check = await call("tools/call", { name: "kintsugi_check", arguments: { path: "README" } });
  assert.ok(check.result.structuredContent.diagnostics.every((d) => d.path.startsWith("README")));
  const why = await call("tools/call", { name: "kintsugi_why", arguments: { file: "README.md", line: 3 } });
  assert.equal(why.result.structuredContent.quantity.names[0], "SESSION_TTL_MS");
  const bad = await call("tools/call", { name: "nope", arguments: {} });
  assert.equal(bad.error.code, -32602);
  p.kill();
});
