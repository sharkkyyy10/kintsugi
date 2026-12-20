#!/usr/bin/env node
// Serve site/dist through the real worker (worker/index.js) on 127.0.0.1, the way Cloudflare would.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, dirname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import worker from "../worker/index.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIST = join(ROOT, "site", "dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };

const ASSETS = {
  async fetch(req) {
    const url = new URL(req.url);
    let p = decodeURIComponent(url.pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = normalize(join(DIST, p));
    if (!file.startsWith(DIST)) return new Response("no", { status: 403 });
    try { return new Response(await readFile(file), { headers: { "content-type": TYPES[extname(file)] || "application/octet-stream" } }); }
    catch { return new Response("not found", { status: 404 }); }
  },
};

export function serve(port = Number(process.env.PORT || 8787)) {
  const server = createServer(async (req, res) => {
    const url = `http://127.0.0.1:${port}${req.url}`;
    const r = await worker.fetch(new Request(url, { method: req.method, headers: req.headers }), { ASSETS });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await serve();
  console.log(`http://127.0.0.1:${s.address().port}`);
}
