// Language server: diagnostics on every file, hover explanations with history, quick fixes.
// Works in any editor that speaks LSP (VS Code, Zed, Neovim, Helix, Emacs, Sublime).
import { fileURLToPath, pathToFileURL } from "node:url";
import { relative, resolve, sep } from "node:path";
import { lspTransport } from "./jsonrpc.mjs";
import { Workspace } from "./workspace.mjs";
import { isRepo, repoTop } from "./git.mjs";
import { chronofold, dateFlags } from "./history.mjs";
import { explain } from "../core/engine.mjs";
import { VERSION } from "../core/index.mjs";

const SEVERITY = { error: 1, warning: 2, info: 3, hint: 4 };

function positionOf(text, offset) {
  let line = 0, last = 0;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) { line++; last = i + 1; }
  return { line, character: Math.max(0, offset - last) };
}

function offsetOf(text, pos) {
  let line = 0, i = 0;
  while (line < pos.line && i < text.length) { if (text.charCodeAt(i) === 10) line++; i++; }
  return Math.min(text.length, i + pos.character);
}

export function createServer(send, { debounceMs = 120 } = {}) {
  let ws = null;
  let root = null;
  let result = null;
  let published = new Set();
  let timer = null;
  let history = null;
  let shutdown = false;
  const toUri = (p) => pathToFileURL(resolve(root, p)).href;
  const toPath = (uri) => { try { return relative(root, fileURLToPath(uri)).split(sep).join("/"); } catch { return null; } };

  const publish = () => {
    if (!ws) return;
    result = ws.analyze();
    const texts = ws.texts();
    const byPath = new Map();
    for (const d of result.diagnostics) {
      const text = texts.get(d.path);
      if (text === undefined) continue;
      if (!byPath.has(d.path)) byPath.set(d.path, []);
      byPath.get(d.path).push({
        range: { start: positionOf(text, d.start), end: positionOf(text, d.end) },
        severity: SEVERITY[d.severity] || 3,
        source: "kintsugi",
        code: d.code,
        message: d.message,
        data: d.fix ? { fix: d.fix } : undefined,
        relatedInformation: (d.related || []).filter((x) => texts.has(x.path)).map((x) => ({
          location: { uri: toUri(x.path), range: { start: positionOf(texts.get(x.path), x.start ?? 0), end: positionOf(texts.get(x.path), x.end ?? x.start ?? 0) } },
          message: x.message,
        })),
      });
    }
    for (const p of published) if (!byPath.has(p)) send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri: toUri(p), diagnostics: [] } });
    for (const [p, diagnostics] of byPath) send({ jsonrpc: "2.0", method: "textDocument/publishDiagnostics", params: { uri: toUri(p), diagnostics } });
    published = new Set(byPath.keys());
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(publish, debounceMs); };

  const reply = (id, res) => send({ jsonrpc: "2.0", id, result: res });
  const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

  function hover(params) {
    const p = toPath(params.textDocument.uri);
    const text = p && ws.texts().get(p);
    if (!result || text === undefined) return null;
    const e = explain(result, p, offsetOf(text, params.position));
    if (!e) return null;
    const lines = [];
    if (e.kind === "claim") lines.push(`**Kintsugi** · ${e.target.status === "ok" ? "✓ agrees with its sources" : "✗ " + e.target.status}`);
    else lines.push(`**Kintsugi** · \`${e.target.key}\` = ${e.target.value}${e.target.scaleExplained ? " *(unit inferred from the docs)*" : ""}`);
    if (e.quantity) lines.push(`Quantity: ${e.quantity.names.map((n) => `\`${n}\``).join(", ")}`);
    for (const f of e.facts.slice(0, 6)) lines.push(`- source \`${f.key}\` = **${f.value}** — ${f.path}:${f.line + 1}`);
    for (const c of e.claims.slice(0, 6)) lines.push(`- ${c.status === "ok" ? "✓" : "✗"} ${c.says} — ${c.path}:${c.line + 1}`);
    if (e.kind === "claim" && e.target.status !== "ok" && isRepo(root)) {
      if (!history) history = dateFlags(chronofold(repoTop(root), { max: 400 }));
      const w = history.find((x) => x.path === e.target.path && x.sentence === e.target.sentence);
      if (w && w.commit) lines.push(`\nFalse since \`${w.commit.slice(0, 7)}\` (${w.date.slice(0, 10)}, ${w.author}: “${w.subject}”)${w.factsBefore ? ` — ${w.factsBefore} → ${w.factsAfter}` : ""}`);
    }
    return { contents: { kind: "markdown", value: lines.join("\n") } };
  }

  function codeActions(params) {
    const actions = [];
    for (const d of params.context.diagnostics || []) {
      if (d.source !== "kintsugi" || !d.data || !d.data.fix) continue;
      const fx = d.data.fix;
      const text = ws.texts().get(fx.path);
      if (text === undefined) continue;
      actions.push({
        title: `Repair: write “${fx.newText}”`,
        kind: "quickfix",
        diagnostics: [d],
        isPreferred: true,
        edit: { changes: { [toUri(fx.path)]: [{ range: { start: positionOf(text, fx.start), end: positionOf(text, fx.end) }, newText: fx.newText }] } },
      });
    }
    return actions;
  }

  return function handle(msg) {
    const { id, method, params } = msg;
    try {
      switch (method) {
        case "initialize": {
          const folder = (params.workspaceFolders && params.workspaceFolders[0] && params.workspaceFolders[0].uri) || params.rootUri;
          root = folder ? fileURLToPath(folder) : process.cwd();
          ws = new Workspace(root).load();
          return reply(id, {
            capabilities: { textDocumentSync: { openClose: true, change: 1, save: { includeText: false } }, hoverProvider: true, codeActionProvider: { codeActionKinds: ["quickfix"] } },
            serverInfo: { name: "kintsugi", version: VERSION },
          });
        }
        case "initialized": publish(); return;
        case "textDocument/didOpen": { const p = toPath(params.textDocument.uri); if (p) { ws.set(p, params.textDocument.text); schedule(); } return; }
        case "textDocument/didChange": { const p = toPath(params.textDocument.uri); const ch = params.contentChanges[params.contentChanges.length - 1]; if (p && ch) { ws.set(p, ch.text); history = null; schedule(); } return; }
        case "textDocument/didSave": { ws.overlay.clear(); ws.load(); history = null; schedule(); return; }
        case "textDocument/didClose": { const p = toPath(params.textDocument.uri); if (p) { ws.set(p, null); schedule(); } return; }
        case "workspace/didChangeWatchedFiles": { ws.load(); history = null; schedule(); return; }
        case "textDocument/hover": return reply(id, hover(params));
        case "textDocument/codeAction": return reply(id, codeActions(params));
        case "shutdown": shutdown = true; clearTimeout(timer); return reply(id, null);
        case "exit": process.exit(shutdown ? 0 : 1); return;
        default: if (id !== undefined) return fail(id, -32601, `method not found: ${method}`);
      }
    } catch (err) {
      if (id !== undefined) fail(id, -32603, String(err.message || err));
    }
  };
}

export async function startLsp(input = process.stdin, output = process.stdout) {
  let handle;
  const send = lspTransport(input, output, (m) => handle(m));
  handle = createServer(send);
}
