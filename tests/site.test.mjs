import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { badge, badgeSvg } from "../worker/index.js";
import { seams, summary, crackItems, benchTable, benchLede, survivalSvg, survivalLede, modelsTable, expectHtml, modelLabel, killTestsHtml, oddsHtml } from "../site/src/view.mjs";
import { DEMO } from "../site/src/demo.mjs";
import { extractFile, analyze } from "../core/index.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("the demo project shows seven cracks, all repairable but the broken rule", () => {
  const r = analyze(Object.entries(DEMO).map(([path, text]) => extractFile({ path, text })));
  assert.equal(r.diagnostics.length, 7);
  assert.equal(r.diagnostics.filter((d) => d.fix).length, 6);
  assert.ok(r.diagnostics.some((d) => d.code === "invariant-violated"));
  assert.match(summary(r), /7 cracks/);
  assert.match(crackItems(r), /Repair: “15 minutes”/);
});

test("seams escape HTML and mark only the false spans", () => {
  const html = seams("a <b> 30 minutes", [{ start: 6, end: 16 }]);
  assert.equal(html, 'a &lt;b&gt; <mark class="crack">30 minutes</mark>\n');
});

test("benchmark rendering", () => {
  const data = { totals: { repos: 2, tp: 3, fp: 0, precision: 1, baselineHeadFlags: 40, checked: 5, quantitative: 50 }, results: [{ repo: "x", facts: 3, checked: 2, quantitative: 9, flags: 1, baselineHeadFlags: 4 }] };
  assert.match(benchTable(data), /<td>x<\/td>/);
  assert.match(benchLede(data), /3 of 3 cracks were real/);
});

test("model results name no model: a letter and a size only", () => {
  const data = { models: [{ name: "m1", asked: 120, rawAccuracy: 0.25, healedAccuracy: 0.5, fossil: 3, confusion: 4, fabrication: 20 }, { name: "m2", asked: 110, rawAccuracy: 0.2, healedAccuracy: 0.4, fossil: 1, confusion: 2, fabrication: 30 }],
    phantoms: [{ name: "retryJitterMs", models: 2, mentions: 4 }], debt: [{ name: "SESSION_TTL", wrong: 2, total: 2, consensus: 1, consensusValue: "30 minutes" }, { name: "Z", wrong: 0, total: 2 }] };
  const html = modelsTable(data, { m1: "8B", m2: "7B" });
  assert.match(html, /model A \(8B parameters\)<\/td><td class="num">120<\/td><td class="num">25%<\/td><td class="num">50%/);
  assert.match(html, /model B \(7B parameters\)/);
  assert.doesNotMatch(html, /m1|m2/);
  const ex = expectHtml(data);
  assert.match(ex, /<code>retryJitterMs<\/code> <span class="n">2 models, 4 mentions/);
  assert.match(ex, /SESSION_TTL<\/code> <span class="n">2 of 2 answers wrong, 100% of them saying 30 minutes/);
  assert.doesNotMatch(ex, /<code>Z</);
  assert.equal(modelLabel(2, {}, "x"), "model C");
});

test("kill tests are shown exactly as recorded, negative results included", () => {
  const html = killTestsHtml({ tests: [{ name: "A", phase: "P1", outcome: "pass", measured: "3 < 4" }, { name: "B", phase: "P2", outcome: "negative", measured: "none" }] });
  assert.match(html, /<li class="kt pass"><strong>A<\/strong> <span class="n">P1 · passed<\/span><br>3 &lt; 4<\/li>/);
  assert.match(html, /class="kt neg"><strong>B<\/strong> <span class="n">P2 · negative result/);
  assert.match(killTestsHtml({ tests: [{ name: "C", phase: "P3", outcome: "inconclusive", measured: "n=2" }] }), /P3 · inconclusive/, "an unknown outcome is shown as written, not as negative");
  assert.equal(killTestsHtml(null), "");
  const recorded = JSON.parse(readFileSync(join(ROOT, "bench", "killtests.json"), "utf8"));
  assert.ok(recorded.tests.every((t) => ["pass", "negative"].includes(t.outcome) && t.measured));
});

test("the odds come only from the result files", () => {
  const html = oddsHtml({
    bench: { totals: { halfLife: { claims: 8028 }, competingRisks: { edits: 2822, at: { 365: { drift: 0.0258, naiveDrift: 0.031 }, 730: { drift: 0.0359, naiveDrift: 0.0489 } } } } },
    memory: { budgets: { "0.05": { asks: 5175, world: 310, decay: 315, ttl: 315, bayes: 330, oracle: 207 } } },
    calibration: { n: 23, meanP: 0.894, precision: 0.957, brier: 0.0604, table: [{ lo: 0.8, hi: 1, n: 20, meanP: 0.928, observed: 0.95 }] },
  });
  assert.match(html, /8028 prose claims .* 2822 were edited .* 2\.6% went false within a year and 3\.6% within two; naive 1 − Kaplan–Meier says 3\.1% and 4\.9%/);
  assert.match(html, /<td>5%<\/td><td class="num">310<\/td><td class="num">315<\/td><td class="num">315<\/td><td class="num">330<\/td><td class="num">207<\/td>/);
  assert.match(html, /23 labelled cracks .* averaged 89\.4% while 95\.7% were real \(Brier 0\.060\)\. That is too few/);
  assert.equal(oddsHtml({}), "");
});

test("truth half-life: a step line through every death, and an honest sentence", () => {
  const hl = { claims: 120, deaths: 2, medianDays: null, s365: 0.98, ci365: { lo: 0.95, hi: 1 }, maxFollowUpDays: 730, curve: [{ t: 100, s: 0.99 }, { t: 400, s: 0.97 }] };
  const svg = survivalSvg(hl, { width: 640, height: 200, pad: 32 });
  const d = /<path class="km" d="([^"]+)"/.exec(svg)[1];
  assert.match(d, /^M32\.0,16\.0 H\d+\.\d V\d+\.\d H\d+\.\d V\d+\.\d H608\.0$/, "starts at 100%, steps at each death, runs to the end of follow-up");
  assert.equal((d.match(/V/g) || []).length, 2);
  assert.match(survivalLede(hl), /120 prose claims .* 2 turned false .* 98% were still true \(95% band 95%–100%\)\. The median was not reached within 730 days\./);
  assert.match(survivalLede({ ...hl, claims: 40 }), /Only 40 prose claims .* needs more history/);
  assert.equal(survivalSvg({ curve: [] }), "");
});

test("worker: health, badges, security headers, SPA fallback", async () => {
  const assets = { fetch: async (req) => (new URL(req.url).pathname === "/index.html" ? new Response("<title>Kintsugi</title>", { headers: { "content-type": "text/html" } }) : new Response("nf", { status: 404 })) };
  const h = await worker.fetch(new Request("https://k.test/healthz"), { ASSETS: assets });
  assert.equal(await h.text(), "ok");
  const page = await worker.fetch(new Request("https://k.test/some/route", { headers: { accept: "text/html" } }), { ASSETS: assets });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /connect-src 'self' https:\/\/api\.github\.com/);
  const fake = async (url) => (url.includes("good/repo") ? new Response(JSON.stringify({ cracks: 0 })) : url.includes("bad/repo") ? new Response(JSON.stringify({ cracks: 3 })) : new Response("nf", { status: 404 }));
  assert.equal((await badge("good/repo", fake)).value, "no cracks");
  assert.equal((await badge("bad/repo", fake)).value, "3 cracks");
  assert.equal((await badge("none/repo", fake)).value, "no report");
  assert.equal((await badge("../../etc", fake)).value, "bad repo");
  assert.match(badgeSvg("kintsugi", "<x>", "#000"), /&lt;x&gt;/);
});

test("site builds with the engine and benchmark inside", () => {
  execFileSync(process.execPath, [join(ROOT, "scripts", "build-site.mjs")]);
  for (const f of ["index.html", "app.mjs", "view.mjs", "demo.mjs", "style.css", "favicon.svg", "core/index.mjs", "core/engine.mjs"]) assert.ok(existsSync(join(ROOT, "site", "dist", f)), f);
});

// End-to-end in a real browser when one is available (CHROME_PATH or /usr/bin/google-chrome).
const chrome = process.env.CHROME_PATH || ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p));
let puppeteer = null;
try { puppeteer = (await import("puppeteer-core")).default; } catch { /* optional */ }
test("browser: playground finds, repairs and clears the cracks", { skip: !chrome || !puppeteer ? "no browser or puppeteer-core" : false }, async () => {
  const { serve } = await import("../scripts/dev-site.mjs");
  const server = await serve(0 || 8798);
  const browser = await puppeteer.launch({ executablePath: chrome, args: ["--no-sandbox", "--disable-gpu"] });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto("http://127.0.0.1:8798/", { waitUntil: "networkidle0" });
    assert.match(await page.$eval("#summary", (e) => e.textContent), /7 cracks/);
    assert.equal(await page.$$eval("#mirror mark.crack", (m) => m.length) > 0, true);
    // the truth half-life section draws the published curve and states its numbers
    await page.waitForFunction(() => document.querySelector("#halflife path.km") && !/Loading/.test(document.getElementById("halflife-lede").textContent));
    assert.match(await page.$eval("#halflife-lede", (e) => e.textContent), /prose claims followed through history; \d+ turned false/);
    assert.match(await page.$eval("#halflife path.km", (e) => e.getAttribute("d")), /^M[\d.]+,[\d.]+( H[\d.]+ V[\d.]+)+ H[\d.]+$/);
    await page.click("#repair");
    await page.waitForFunction(() => /^1 crack/.test(document.getElementById("summary").textContent));
    await page.click("#reset");
    await page.waitForFunction(() => /7 cracks/.test(document.getElementById("summary").textContent));
    await page.click("#mend");
    await page.waitForSelector("#mended ins");
    assert.match(await page.$eval("#mended", (e) => e.textContent), /3 cracks mended/);
    await page.click('button[data-path="src/config.ts"]');
    assert.match(await page.$eval("#text", (e) => e.value), /SESSION_TTL_MS/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); server.close(); }
});

test("mend section: gold HTML with sources and phantom names", async () => {
  const { mend, knownIdentifiersOf } = await import("../core/index.mjs");
  const { mendHtml } = await import("../site/src/view.mjs");
  const list = Object.entries(DEMO).map(([path, text]) => ({ path, text }));
  const answer = "Ferry keeps you signed in: a session lasts 30 minutes, uploads can be up to 10 MB, and the server runs on port 3000. The request timeout is 5 seconds. You can raise it with `uploadBurstLimit`.";
  const r = mend(list.map((f) => extractFile(f)), answer, { known: knownIdentifiersOf(list) });
  const html = mendHtml(answer, r);
  assert.match(html, /<del>30 minutes<\/del> <ins>15 minutes<\/ins>/);
  assert.match(html, /<del>5 seconds<\/del> <ins>20 minutes<\/ins>/);
  assert.match(html, /3 cracks mended in 4 checked claims/);
  assert.match(html, /<code>uploadBurstLimit<\/code>/);
  assert.match(html, /from src\/config\.ts:2/);
});
