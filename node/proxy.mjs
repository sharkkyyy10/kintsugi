// The healing layer: a local proxy in front of any model served over a chat-completions or a messages API.
//
//   heal in flight   the answer streams through sentence by sentence; each sentence with a checkable
//                    claim is mended against the project before it reaches the client.
//   splice & resume  when a sentence cracks and the upstream accepts a partial assistant turn, the
//                    stream is cut at the crack, the gold repair is spliced in, and the model continues
//                    from the repaired text, so the rest of the answer builds on the truth.
//   inoculate        before a request, facts this model has broken before (and that the prompt touches)
//                    are given to it in one short verified note. Nothing else is added.
//
// Keys are passed through to the upstream and never stored or logged. Binds to 127.0.0.1 by default.
import { createServer } from "node:http";
import { mend } from "../core/mend.mjs";
import { tokenize, isStop } from "../core/text.mjs";
import { findMentions } from "../core/extract-prose.mjs";
import { newCounts, countTransitions, cascade } from "../core/cascade.mjs";

// Forward every client header except hop-by-hop ones; keys pass through untouched and are never stored.
const DROP_HEADERS = new Set(["host", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade", "accept-encoding", "te", "trailer", "proxy-authorization", "proxy-connection"]);

const approxTokens = (s) => Math.ceil(String(s).length / 4);

function maybeCheckable(sentence) {
  return /\d/.test(sentence) || /`[^`]+`/.test(sentence) || /\b(default|is|are)\b[^.]*`/.test(sentence) || findMentions(sentence).length > 0;
}

/** Split off complete sentences from a buffer (keeps "e.g.", "i.e.", decimals). Returns [sentences[], rest]. */
export function takeSentences(buf) {
  const out = [];
  let from = 0, cut = 0;
  const re = /([.!?])(\s+)|\n\n/g;
  let m;
  while ((m = re.exec(buf))) {
    const end = m.index + m[0].length;
    const before = buf.slice(Math.max(0, m.index - 4), m.index + 1).toLowerCase();
    if (m[1] && /(e\.g\.|i\.e\.|etc\.|vs\.|\bno\.)$/.test(before)) continue;
    out.push(buf.slice(cut, end));
    cut = end;
  }
  void from;
  return [out, buf.slice(cut)];
}

/**
 * Seams of one answer in order: [{ quantity, said, spliced }]. Counts later seams that say a value already
 * spliced away in this same answer: the model repeated a figure it had been given the repair for.
 */
export function repeatsOfMended(order) {
  const mended = new Set();
  let n = 0;
  for (const s of order) {
    const k = `${s.quantity}|${s.said}`;
    if (mended.has(k)) n++;
    if (s.spliced) mended.add(k);
  }
  return n;
}

/** p50 and p95 of the healing time per checked text (a sentence on a stream, a whole answer otherwise), in milliseconds (nearest rank). */
export function timingOf(ms) {
  if (!ms.length) return { n: 0, p50: 0, p95: 0 };
  const s = [...ms].sort((a, b) => a - b), at = (q) => s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)];
  return { n: s.length, p50: Math.round(at(0.5) * 100) / 100, p95: Math.round(at(0.95) * 100) / 100 };
}

/** One short verified note for the facts this model has broken before and the prompt now touches. */
export function inoculation(ledger, model, prompt) {
  if (!ledger) return null;
  const words = new Set(tokenize(prompt || "").map((t) => t.tok).filter((t) => !isStop(t)));
  const lines = [];
  for (const f of ledger.fracturesFor(model)) {
    const name = String(f.quantity || "");
    const toks = tokenize(name.replace(/[_.]/g, " ")).map((t) => t.tok).filter((t) => !isStop(t));
    if (!toks.length || !toks.some((t) => words.has(t))) continue;
    lines.push(`${name} = ${f.truth}${f.evidence ? ` (${f.evidence.path}:${f.evidence.line})` : ""}`);
  }
  if (!lines.length) return null;
  return `Verified facts about this project (from its source):\n${[...new Set(lines)].join("\n")}`;
}

/**
 * createHealer({ base, history, blobs, known, ledger, upstream, provider, prefill, style, maxSplices, fetchImpl })
 *   base: extracted project files; upstream: base URL; provider: "chat" | "messages";
 *   prefill: "messages" | "vllm" | "none" (whether the upstream continues a partial assistant turn).
 * Returns an http.Server (not listening). Stats are on server.kintsugi.
 */
export function createHealer(opts) {
  const o = { provider: "chat", prefill: opts.provider === "messages" ? "messages" : "none", style: "gold", maxSplices: 3, fetchImpl: fetch, ...opts };
  const stats = { requests: 0, sentences: 0, checked: 0, seams: 0, splices: 0, inoculations: 0, injectedTokens: 0, splicedResponses: 0, repeatsAfterSplice: 0, seamsLog: [] };
  const transitions = newCounts();

  const timings = []; // milliseconds spent in heal() per checked text, kept for the last 5,000
  const heal = (text, model) => {
    const t0 = performance.now();
    const r = mend(o.base, text, { history: o.history, blobs: o.blobs, known: o.known, style: "clean" });
    if (r.checked) { timings.push(performance.now() - t0); if (timings.length > 5000) timings.shift(); }
    stats.checked += r.checked;
    if (r.seams.length) {
      stats.seams += r.seams.length;
      for (const s of r.seams) {
        stats.seamsLog.push({ model, ...s });
        if (o.ledger) o.ledger.fracture(model, s);
      }
      if (o.ledger) o.ledger.save();
    }
    return r;
  };

  const goldText = (sentence, r) => {
    if (!r.seams.length) return sentence;
    if (o.style === "clean") return r.mended;
    let out = "", at = 0;
    for (const s of r.seams.filter((x) => x.truth !== null).sort((a, b) => a.start - b.start)) {
      if (s.start < at) continue;
      out += sentence.slice(at, s.start) + `~~${s.said}~~ **${s.truth}**`;
      at = s.end;
    }
    return out + sentence.slice(at);
  };

  const footnote = (seams) => {
    if (o.style !== "gold" || !seams.length) return "";
    return `\n\n*Mended by Kintsugi:* ${seams.map((s) => `${s.quantity} is ${s.truth}${s.evidence[0] ? ` (${s.evidence[0].path}:${s.evidence[0].line})` : ""}`).join("; ")}.`;
  };

  function upstreamRequest(path, body, headers) {
    const h = {};
    for (const [k, v] of Object.entries(headers)) if (!DROP_HEADERS.has(k.toLowerCase()) && typeof v === "string") h[k] = v;
    h["content-type"] = "application/json";
    return o.fetchImpl(new URL(path, o.upstream.endsWith("/") ? o.upstream : o.upstream + "/").href.replace(/\/v1\/v1\//, "/v1/"), { method: "POST", headers: h, body: JSON.stringify(body) });
  }

  function withPrefill(body, partial, mended = []) {
    const b = JSON.parse(JSON.stringify(body));
    const text = partial.replace(/\s+$/, "");
    b.messages = [...b.messages, { role: "assistant", content: text }];
    // the repaired text alone does not stop a model from saying the old value again later: state the facts too
    const facts = [...new Set(mended.filter((s) => s.truth !== null).map((s) => `${s.quantity} = ${s.truth}${s.evidence && s.evidence[0] ? ` (${s.evidence[0].path}:${s.evidence[0].line})` : ""}`))];
    if (facts.length) {
      const note = `Verified facts about this project (from its source):\n${facts.join("\n")}`;
      stats.injectedTokens += approxTokens(note);
      if (o.provider === "messages") b.system = b.system ? `${typeof b.system === "string" ? b.system : ""}\n\n${note}` : note;
      else b.messages = [{ role: "system", content: note }, ...b.messages];
    }
    if (o.prefill === "vllm") { b.continue_final_message = true; b.add_generation_prompt = false; }
    return b;
  }

  async function* textDeltas(res, provider) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = block.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("");
        const event = (block.split("\n").find((l) => l.startsWith("event:")) || "").slice(6).trim();
        if (!data) continue;
        if (data === "[DONE]") return;
        let j;
        try { j = JSON.parse(data); } catch { continue; }
        if (provider === "chat") {
          const d = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
          if (d) yield { text: d };
          if (j.choices && j.choices[0] && j.choices[0].finish_reason) yield { finish: j.choices[0].finish_reason, raw: j };
        } else {
          if (j.type === "content_block_delta" && j.delta && j.delta.type === "text_delta") yield { text: j.delta.text };
          else if (j.type === "message_delta") yield { finish: (j.delta && j.delta.stop_reason) || "end_turn", raw: j, event };
          else if (j.type === "message_start") yield { start: j };
        }
      }
    }
  }

  async function streamHealed(req, res, body, path) {
    const model = body.model || "unknown";
    const provider = o.provider;
    const sse = (obj, event) => res.write(`${event ? `event: ${event}\n` : ""}data: ${typeof obj === "string" ? obj : JSON.stringify(obj)}\n\n`);
    const id = `kintsugi-${Date.now().toString(36)}`;
    const emit = (text) => {
      if (!text) return;
      if (provider === "chat") sse({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] });
      else sse({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }, "content_block_delta");
    };
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    if (provider === "messages") {
      sse({ type: "message_start", message: { id, type: "message", role: "assistant", model, content: [], stop_reason: null, usage: { input_tokens: 0, output_tokens: 0 } } }, "message_start");
      sse({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, "content_block_start");
    }
    let emitted = "";
    const allSeams = [];
    let splices = 0;
    let finish = null;
    let current = body;
    const chain = []; // checkable sentences of this response, in order: { cracked, spliced }
    const order = []; // seams of this response, in order, for repeatsOfMended
    while (true) {
      const up = await upstreamRequest(path, { ...current, stream: true }, req.headers);
      if (!up.ok) {
        const t = await up.text();
        if (!emitted) { res.end(); throw Object.assign(new Error(`upstream ${up.status}: ${t.slice(0, 300)}`), { status: up.status }); }
        break;
      }
      let pending = "";
      let spliced = false;
      for await (const ev of textDeltas(up, provider)) {
        if (ev.finish) { finish = ev; continue; }
        if (!ev.text) continue;
        pending += ev.text;
        const [sentences, rest] = takeSentences(pending);
        pending = rest;
        for (const sentence of sentences) {
          stats.sentences++;
          const r = maybeCheckable(sentence) ? heal(sentence, model) : { seams: [] };
          if (r.checked) chain.push({ cracked: r.seams.length > 0, spliced: false });
          if (!r.seams.length) { emit(sentence); emitted += sentence; continue; }
          allSeams.push(...r.seams);
          order.push(...r.seams.map((s) => ({ quantity: s.quantity, said: s.said, spliced: o.prefill !== "none" && splices < o.maxSplices })));
          const fixed = goldText(sentence, r);
          emit(fixed);
          emitted += o.style === "gold" ? r.mended : fixed;
          if (o.prefill !== "none" && splices < o.maxSplices) {
            chain[chain.length - 1].spliced = true;
            splices++;
            stats.splices++;
            spliced = true;
            try { await up.body.cancel(); } catch { /* already closed */ }
            break;
          }
        }
        if (spliced) break;
      }
      if (spliced) { current = withPrefill(body, emitted, allSeams); continue; } // rebuilt from the original request: one assistant turn, every fact mended so far
      if (pending) {
        stats.sentences++;
        const r = maybeCheckable(pending) ? heal(pending, model) : { seams: [] };
        if (r.checked) chain.push({ cracked: r.seams.length > 0, spliced: false });
        allSeams.push(...r.seams);
        order.push(...r.seams.map((s) => ({ quantity: s.quantity, said: s.said, spliced: false })));
        emit(goldText(pending, r));
        emitted += pending;
      }
      break;
    }
    countTransitions(chain, transitions);
    if (splices) { stats.splicedResponses++; stats.repeatsAfterSplice += repeatsOfMended(order); }
    emit(footnote(allSeams));
    if (provider === "chat") {
      sse({ id, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: {}, finish_reason: (finish && finish.finish) || "stop" }] });
      res.write(`: kintsugi ${JSON.stringify({ seams: allSeams.length, splices })}\n\n`);
      sse("[DONE]");
    } else {
      sse({ type: "content_block_stop", index: 0 }, "content_block_stop");
      sse({ type: "message_delta", delta: { stop_reason: (finish && finish.finish) || "end_turn", stop_sequence: null }, usage: { output_tokens: approxTokens(emitted) } }, "message_delta");
      res.write(`: kintsugi ${JSON.stringify({ seams: allSeams.length, splices })}\n\n`);
      sse({ type: "message_stop" }, "message_stop");
    }
    res.end();
  }

  async function plainHealed(req, res, body, path) {
    const model = body.model || "unknown";
    const up = await upstreamRequest(path, { ...body, stream: false }, req.headers);
    const t = await up.text();
    if (!up.ok) { res.writeHead(up.status, { "content-type": "application/json" }); res.end(t); return; }
    const j = JSON.parse(t);
    const get = () => (o.provider === "chat" ? j.choices[0].message.content : (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join(""));
    const set = (text) => { if (o.provider === "chat") j.choices[0].message.content = text; else j.content = [{ type: "text", text }]; };
    const text = get() || "";
    const r = heal(text, model);
    if (r.seams.length) {
      const gold = o.style === "clean" ? r.mended : goldText(text, r) + footnote(r.seams);
      set(gold);
    }
    j.kintsugi = { seams: r.seams.map((s) => ({ said: s.said, truth: s.truth, quantity: s.quantity, anatomy: s.anatomy, evidence: s.evidence })), checked: r.checked, unchecked: r.unchecked };
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(j));
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/kintsugi/health") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, provider: o.provider, prefill: o.prefill })); return; }
      if (req.method === "GET" && url.pathname === "/kintsugi/stats") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ...stats, seamsLog: stats.seamsLog.slice(-50), transitions, cascade: cascade(transitions), timing: timingOf(timings) })); return; }
      const route = o.provider === "chat" ? /\/chat\/completions$/ : /\/messages$/;
      if (req.method !== "POST" || !route.test(url.pathname)) { res.writeHead(404, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "not a healed route" })); return; }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      stats.requests++;
      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const lastUser = [...msgs].reverse().find((m) => m.role === "user");
      const prompt = lastUser ? (typeof lastUser.content === "string" ? lastUser.content : (lastUser.content || []).map((c) => c.text || "").join(" ")) : "";
      const note = inoculation(o.ledger, body.model || "unknown", prompt);
      if (note) {
        stats.inoculations++;
        stats.injectedTokens += approxTokens(note);
        if (o.provider === "messages") body.system = body.system ? `${typeof body.system === "string" ? body.system : ""}\n\n${note}` : note;
        else body.messages = [{ role: "system", content: note }, ...msgs];
      }
      if (body.stream) await streamHealed(req, res, body, url.pathname);
      else await plainHealed(req, res, body, url.pathname);
    } catch (err) {
      if (!res.headersSent) { res.writeHead(err.status || 502, { "content-type": "application/json" }); res.end(JSON.stringify({ error: String(err.message || err) })); }
      else res.end();
    }
  });
  server.kintsugi = stats;
  return server;
}
