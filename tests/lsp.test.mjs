import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { writeProject, DRIFT, cleanup } from "./helpers/project.mjs";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "kintsugi.mjs");
const dir = writeProject(DRIFT);
after(() => cleanup(dir));

function client() {
  const p = spawn(process.execPath, [BIN, "lsp"], { cwd: dir });
  let buf = Buffer.alloc(0);
  const waiters = [];
  const msgs = [];
  p.stdout.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const sep = buf.indexOf("\r\n\r\n");
      if (sep < 0) break;
      const len = Number(/Content-Length: (\d+)/.exec(buf.slice(0, sep).toString())[1]);
      if (buf.length < sep + 4 + len) break;
      const m = JSON.parse(buf.slice(sep + 4, sep + 4 + len).toString());
      buf = buf.slice(sep + 4 + len);
      msgs.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    }
  });
  const send = (m) => { const b = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...m })); p.stdin.write(`Content-Length: ${b.length}\r\n\r\n`); p.stdin.write(b); };
  const wait = (pred, ms = 8000) => new Promise((resolve, reject) => {
    const hit = msgs.find(pred);
    if (hit) return resolve(hit);
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    waiters.push({ pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
  });
  return { p, send, wait, msgs };
}

test("language server: diagnostics, hover, quick fix, live edits", async () => {
  const c = client();
  const root = pathToFileURL(dir).href;
  const readme = pathToFileURL(join(dir, "README.md")).href;
  c.send({ id: 1, method: "initialize", params: { rootUri: root, capabilities: {} } });
  const init = await c.wait((m) => m.id === 1);
  assert.equal(init.result.serverInfo.name, "kintsugi");
  assert.equal(init.result.capabilities.hoverProvider, true);
  c.send({ method: "initialized", params: {} });
  const diag = await c.wait((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === readme);
  const d = diag.params.diagnostics.find((x) => /30 minutes/.test(x.message));
  assert.ok(d, "README diagnostic published");
  assert.equal(d.severity, 1);
  assert.equal(d.range.start.line, 2);
  assert.ok(d.relatedInformation.length >= 1);
  c.send({ id: 2, method: "textDocument/hover", params: { textDocument: { uri: readme }, position: d.range.start } });
  const hover = await c.wait((m) => m.id === 2);
  assert.match(hover.result.contents.value, /SESSION_TTL_MS/);
  c.send({ id: 3, method: "textDocument/codeAction", params: { textDocument: { uri: readme }, range: d.range, context: { diagnostics: [d] } } });
  const act = await c.wait((m) => m.id === 3);
  assert.equal(act.result[0].edit.changes[readme][0].newText, "15 minutes");
  // live edit: fix the sentence in the buffer, diagnostics update without saving
  const fixedText = (await import("node:fs")).readFileSync(join(dir, "README.md"), "utf8").replace("30 minutes", "15 minutes");
  c.msgs.length = 0;
  c.send({ method: "textDocument/didOpen", params: { textDocument: { uri: readme, languageId: "markdown", version: 1, text: fixedText } } });
  const after = await c.wait((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === readme);
  assert.equal(after.params.diagnostics.some((x) => /30 minutes/.test(x.message)), false);
  c.send({ id: 4, method: "shutdown" });
  await c.wait((m) => m.id === 4);
  c.send({ method: "exit" });
  const code = await new Promise((r) => c.p.on("exit", r));
  assert.equal(code, 0);
});
