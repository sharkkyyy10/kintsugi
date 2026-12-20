// Edge entry point: static site, health check, and README badges.
const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' https://api.github.com https://raw.githubusercontent.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

function withHeaders(res) {
  const h = new Headers(res.headers);
  h.set("content-security-policy", CSP);
  h.set("x-content-type-options", "nosniff");
  h.set("referrer-policy", "strict-origin-when-cross-origin");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function badgeSvg(label, value, color) {
  const w1 = Math.round(8 + label.length * 6.5), w2 = Math.round(10 + value.length * 6.8);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w1 + w2}" height="20" role="img" aria-label="${esc(label)}: ${esc(value)}"><rect width="${w1}" height="20" fill="#1d2420"/><rect x="${w1}" width="${w2}" height="20" fill="${color}"/><g fill="#eef1ea" font-family="Verdana,DejaVu Sans,sans-serif" font-size="11"><text x="6" y="14">${esc(label)}</text><text x="${w1 + 5}" y="14">${esc(value)}</text></g></svg>`;
}

export async function badge(repo, fetcher = fetch) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || "")) return { label: "kintsugi", value: "bad repo", color: "#9a3a2c" };
  try {
    const res = await fetcher(`https://raw.githubusercontent.com/${repo}/HEAD/.kintsugi/report.json`, { cf: { cacheTtl: 600 } });
    if (!res.ok) return { label: "kintsugi", value: "no report", color: "#6b7a70" };
    const r = await res.json();
    if (typeof r.cracks !== "number") return { label: "kintsugi", value: "no report", color: "#6b7a70" };
    if (r.cracks === 0) return { label: "kintsugi", value: "no cracks", color: "#a87b1e" };
    return { label: "kintsugi", value: `${r.cracks} crack${r.cracks === 1 ? "" : "s"}`, color: "#9a3a2c" };
  } catch {
    return { label: "kintsugi", value: "unavailable", color: "#6b7a70" };
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/healthz") return new Response("ok", { headers: { "content-type": "text/plain", "cache-control": "no-store" } });
    if (url.pathname === "/badge" || url.pathname === "/badge.svg") {
      const b = await badge(url.searchParams.get("repo"));
      return new Response(badgeSvg(b.label, b.value, b.color), { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=600" } });
    }
    let res = await env.ASSETS.fetch(request);
    if (res.status === 404 && (request.headers.get("accept") || "").includes("text/html")) {
      res = await env.ASSETS.fetch(new Request(new URL("/index.html", url), request));
    }
    return withHeaders(res);
  },
};
