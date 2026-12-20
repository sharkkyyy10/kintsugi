// MCP server (stdio): verified facts for agents, so they stop acting on stale docs.
import { resolve } from "node:path";
import { lineTransport } from "./jsonrpc.mjs";
import { Workspace } from "./workspace.mjs";
import { isRepo, repoTop } from "./git.mjs";
import { chronofold, dateFlags } from "./history.mjs";
import { buildPack } from "../core/pack.mjs";
import { explain } from "../core/engine.mjs";
import { VERSION } from "../core/index.mjs";
import { report } from "./cli.mjs";
import { mend, knownIdentifiersOf } from "../core/mend.mjs";
import { agentDelta, snapshotSeen } from "../core/knowers.mjs";
import { factHistory } from "./history.mjs";
import { Ledger } from "./ledger.mjs";

const TOOLS = [
  {
    name: "kintsugi_context",
    description: "Verified facts about this project for a question: each value is checked against code and config at a git blob, one statement per quantity (never two that contradict), plus a list of doc sentences that are currently false.",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "What you need to know, e.g. 'session timeout and retry policy'" }, budget: { type: "integer", description: "Approximate token budget", default: 1500 } }, required: ["query"] },
  },
  {
    name: "kintsugi_check",
    description: "List every contradiction between docs, comments, configs and code in the project, with suggested repairs.",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "Only report diagnostics for files under this path" } } },
  },
  {
    name: "kintsugi_why",
    description: "Explain the claim or definition at a file and line: which quantity it is, every source, and whether it is true.",
    inputSchema: { type: "object", properties: { file: { type: "string" }, line: { type: "integer", description: "1-based line" } }, required: ["file", "line"] },
  },
  {
    name: "kintsugi_history",
    description: "For each currently false sentence, the commit that made it false and what changed.",
    inputSchema: { type: "object", properties: { max: { type: "integer", default: 400 } } },
  },
  {
    name: "kintsugi_mend",
    description: "Check a draft answer about this project before sending it: every claim that contradicts the code or config comes back repaired, with its source file and whether the wrong value was once true (fossil), belongs to another setting (confusion) or was never true (fabrication). Also lists names in the draft that exist nowhere in the project.",
    inputSchema: { type: "object", properties: { answer: { type: "string" }, model: { type: "string", description: "Your model name, so repeated mistakes are remembered" } }, required: ["answer"] },
  },
  {
    name: "kintsugi_since",
    description: "What changed in the given files since you (this agent) last looked at them. Returns only the values that changed, then records what you have now seen. Call it with the files you rely on before answering or editing.",
    inputSchema: { type: "object", properties: { agent: { type: "string", description: "A stable name for you" }, paths: { type: "array", items: { type: "string" } } }, required: ["agent", "paths"] },
  },
];

export function createMcp(send, root = process.cwd()) {
  const ws = new Workspace(resolve(root));
  const fresh = () => { ws.load(); return ws.analyze(); };
  const ok = (id, result) => send({ jsonrpc: "2.0", id, result });
  const err = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });
  const text = (obj, isError = false) => ({ content: [{ type: "text", text: JSON.stringify(obj, null, 2) }], structuredContent: obj, isError });

  function call(name, a = {}) {
    switch (name) {
      case "kintsugi_context": {
        const r = fresh();
        return text(buildPack(r, String(a.query || ""), ws.blobs(), { budget: Number(a.budget) || 1500 }));
      }
      case "kintsugi_check": {
        const rep = report(fresh(), ws.root);
        if (a.path) rep.diagnostics = rep.diagnostics.filter((d) => d.path.startsWith(String(a.path)));
        return text(rep);
      }
      case "kintsugi_why": {
        const r = fresh();
        const t = ws.texts().get(String(a.file));
        if (t === undefined) return text({ error: `not an analysed file: ${a.file}` }, true);
        const lines = t.split("\n");
        let off = 0;
        for (let i = 0; i < Number(a.line) - 1 && i < lines.length; i++) off += lines[i].length + 1;
        let e = null;
        for (let k = 0; k <= (lines[Number(a.line) - 1] || "").length && !e; k += 4) e = explain(r, String(a.file), off + k);
        return text(e || { note: "nothing checkable on that line" });
      }
      case "kintsugi_history": {
        if (!isRepo(ws.root)) return text({ error: "not a git repository" }, true);
        return text({ flags: dateFlags(chronofold(repoTop(ws.root), { max: Number(a.max) || 400 })) });
      }
      case "kintsugi_mend": {
        fresh();
        const history = isRepo(ws.root) ? factHistory(chronofold(repoTop(ws.root), { max: 400 })) : null;
        const known = knownIdentifiersOf([...ws.texts()].map(([path, t]) => ({ path, text: t })));
        const r = mend(ws.extracted(), String(a.answer || ""), { history, known, blobs: ws.blobs(), style: "gold" });
        if (a.model && r.seams.length) { const l = Ledger.open(ws.root); for (const s2 of r.seams) l.fracture(String(a.model), s2); l.save(); }
        return text({ mended: r.mended, gold: r.gold, seams: r.seams, checked: r.checked, unchecked: r.unchecked, phantoms: r.phantoms });
      }
      case "kintsugi_since": {
        fresh();
        const agent = String(a.agent || "agent");
        const paths = (a.paths || []).map(String);
        const l = Ledger.open(ws.root);
        const prev = l.seenBy(agent);
        const current = { blobs: ws.blobs(), extracted: ws.extracted() };
        const known = new Map([...prev].filter(([p]) => paths.includes(p)));
        const changes = agentDelta(known, current);
        const firstTime = paths.filter((p) => !prev.has(p));
        l.saw(agent, snapshotSeen(paths, current));
        l.save();
        return text({ changes, firstTime, note: changes.length ? "These values changed since you last read these files." : "Nothing you rely on has changed since you last looked." });
      }
      default: return null;
    }
  }

  return function handle(msg) {
    const { id, method, params } = msg;
    try {
      switch (method) {
        case "initialize":
          return ok(id, { protocolVersion: (params && params.protocolVersion) || "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "kintsugi", version: VERSION } });
        case "notifications/initialized": case "notifications/cancelled": return;
        case "ping": return ok(id, {});
        case "tools/list": return ok(id, { tools: TOOLS });
        case "tools/call": {
          const res = call(params && params.name, params && params.arguments);
          if (!res) return err(id, -32602, `unknown tool: ${params && params.name}`);
          return ok(id, res);
        }
        default: if (id !== undefined && id !== null) return err(id, -32601, `method not found: ${method}`);
      }
    } catch (e) {
      if (id !== undefined) ok(id, text({ error: String(e.message || e) }, true));
    }
  };
}

export async function startMcp(input = process.stdin, output = process.stdout) {
  let handle;
  const send = lineTransport(input, output, (m) => handle(m));
  handle = createMcp(send, process.env.KINTSUGI_ROOT || process.cwd());
}
