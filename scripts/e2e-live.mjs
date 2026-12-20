#!/usr/bin/env node
// Check a deployed site in a real browser: node scripts/e2e-live.mjs https://kintsugi.<sub>.workers.dev
// Needs puppeteer-core (dev dependency) and Chrome (CHROME_PATH or /usr/bin/google-chrome).
import { existsSync } from "node:fs";

const url = (process.argv[2] || "").replace(/\/$/, "");
if (!/^https?:\/\//.test(url)) { console.error("usage: node scripts/e2e-live.mjs <url>"); process.exit(2); }
const chrome = process.env.CHROME_PATH || ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find((p) => existsSync(p));
if (!chrome) { console.error("no Chrome found: set CHROME_PATH"); process.exit(2); }
const { default: puppeteer } = await import("puppeteer-core");
const browser = await puppeteer.launch({ executablePath: chrome, args: ["--no-sandbox", "--disable-gpu"] });
const fail = (m) => { console.error(`FAIL ${m}`); process.exitCode = 1; };
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  const res = await page.goto(url + "/", { waitUntil: "networkidle0" });
  if (!res || res.status() !== 200) fail(`home page status ${res && res.status()}`);
  if (!/^Kintsugi/.test(await page.title())) fail("title");
  const sum = await page.$eval("#summary", (e) => e.textContent);
  if (!/7 cracks/.test(sum)) fail(`demo summary: ${sum}`);
  await page.click("#repair");
  await page.waitForFunction(() => /^1 crack/.test(document.getElementById("summary").textContent), { timeout: 5000 }).catch(() => fail("repair"));
  const bench = await page.$eval("#bench-lede", (e) => e.textContent);
  if (/not been published|could not be loaded|Loading/.test(bench)) fail(`benchmark: ${bench}`);
  if (errors.length) fail(`page errors: ${errors.join("; ")}`);
  if (!process.exitCode) console.log(`ok ${url}`);
} finally { await browser.close(); }
