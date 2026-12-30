import { test, after } from "node:test";
import assert from "node:assert/strict";
import { chronofold, halfLife } from "../node/history.mjs";
import { lives, afterDrift, documentDisputes, linkBetween, pathsNamed, Homes } from "../node/follow.mjs";
import { aalenJohansen } from "../core/survival.mjs";
import { incidence, medianWait, oneEach } from "../bench/drift/analyze.mjs";
import { kappa, parseCsv } from "../bench/drift/kappa.mjs";
import { repoWithHistory, cleanup } from "./helpers/project.mjs";

const dirs = [];
after(() => dirs.forEach(cleanup));
const replay = (...steps) => { const d = repoWithHistory(steps.map((files, i) => ({ date: `2024-${String(i + 1).padStart(2, "0")}-01T00:00:00Z`, message: `step ${i + 1}`, files }))); dirs.push(d); return chronofold(d); };
const causes = (tl) => lives(tl).map((l) => l.cause);
const ttl = (n) => `export const SESSION_TTL_SECONDS = ${n};\n`, page = (s) => `# App\n\n${s}\n`;

test("drift: the same setting changed its number and the sentence did not", () => {
  const tl = replay({ "src/a.js": ttl(900), "README.md": page("The session TTL is 15 minutes.") }, { "src/a.js": ttl(1800) }, { "README.md": page("The session TTL is 30 minutes.") });
  const L = lives(tl), d = L.find((l) => l.cause === "drift");
  assert.ok(d);
  assert.deepEqual([d.before.raw, d.after.raw, d.link], ["900", "1800", "package"]);
  assert.deepEqual([afterDrift(tl, d).end, Math.round(afterDrift(tl, d).days)], ["corrected", 29]);
  assert.equal(halfLife(tl).events, 1);
});

test("two documents that part ways are no drift, with or without a code value", () => {
  const only = replay({ "docs/a.md": page("The cache lifetime is 10 minutes."), "docs/b.md": page("The cache lifetime is 10 minutes, as agreed.") }, { "docs/b.md": page("The cache lifetime is 20 minutes, as agreed.") });
  assert.deepEqual(lives(only), []);
  assert.equal(halfLife(only).events, 0);
  assert.equal(documentDisputes(only, []).onlyDocs, 1);
  const backed = replay({ "src/a.js": ttl(900), "README.md": page("The session TTL is 15 minutes."), "docs/b.md": page("The session TTL is 15 minutes here.") }, { "docs/b.md": page("The session TTL is 40 minutes here.") });
  assert.equal(causes(backed).includes("drift"), false);
});

test("a value in an unrelated package does not speak for the document, unless the document names it", () => {
  const files = (doc, n) => ({ "skills/breaker/SKILL.md": page(doc), "package.json": "{}\n", "scripts/run.js": `export const REQUEST_TIMEOUT_MS = ${n};\n` });
  assert.deepEqual(causes(replay(files("The request timeout is 3 seconds.", 3000), files("The request timeout is 3 seconds.", 9000))), []);
  assert.deepEqual(causes(replay(files("The request timeout is 3 seconds, see `scripts/run.js`.", 3000), files("The request timeout is 3 seconds, see `scripts/run.js`.", 9000))), ["drift"]);
});

test("the same number read in another unit is a reading, not a change", () => {
  const tl = replay({ "src/a.js": "export const SESSION_TTL = 3600;\n", "README.md": page("The session TTL (`SESSION_TTL`) is 1 hour.") }, { "src/a.js": "export const SESSION_TTL = 3600000;\n" });
  assert.deepEqual(causes(tl).filter((c) => c === "drift"), []);
});

test("a removed setting is gone, and two settings with one name are ambiguous: neither is drift", () => {
  const doc = page("The session TTL is 15 minutes.");
  assert.deepEqual(causes(replay({ "src/a.js": ttl(900), "README.md": doc }, { "src/a.js": "export const other = 1;\n" })), ["gone"]);
  assert.equal(causes(replay({ "src/a.js": ttl(900), "README.md": doc }, { "src/a.js": ttl(1800) + ttl(2400) })).includes("drift"), false);
});

test("links: same package, a named file or folder, and nothing else", () => {
  const h = new Homes();
  for (const p of ["package.json", "packages/a/package.json", "packages/b/package.json"]) h.add(p);
  const link = (doc, code, text = "") => linkBetween(doc, code, h, pathsNamed(text));
  assert.equal(link("packages/a/README.md", "packages/a/src/x.ts"), "package");
  assert.equal(link("packages/a/README.md", "packages/b/src/x.ts"), null);
  assert.equal(link("README.md", "packages/b/src/x.ts"), null);
  assert.equal(link("README.md", "packages/b/src/x.ts", "see ./packages/b/ for more"), "named");
  assert.equal(link("README.md", "packages/b/src/retry-policy.ts", "set in `retry-policy.ts`"), "named");
  assert.equal(link("README.md", "packages/b/src/index.ts", "exported from `index.ts`"), null, "a file name every package has names none of them");
});

test("the fast incidence agrees with the Aalen–Johansen estimator; bursts and waits are counted once", () => {
  const S = Array.from({ length: 300 }, (_, i) => ({ days: (i * 37) % 101, cause: ["drift", "edit", "edit", null][(i * 7) % 4] }));
  const aj = aalenJohansen(S.map((s) => ({ duration: s.days, cause: s.cause })));
  incidence(S, [10, 50, 100]).forEach((v, k) => assert.ok(Math.abs(v - aj.at("drift", [10, 50, 100][k])) < 1e-9));
  const d = (qkey) => ({ cause: "drift", repo: "r", sha: "s", qkey });
  assert.equal(oneEach([d("a"), d("a"), d("b"), { cause: null }]).length, 3);
  assert.equal(medianWait([{ days: 1, ended: true }, { days: 5, ended: false }, { days: 9, ended: true }]), 9);
});

test("kappa: agreement beyond chance, read from quoted CSV", () => {
  assert.equal(kappa([["a", "a"], ["b", "b"]]).kappa, 1);
  assert.ok(Math.abs(kappa([["a", "a"], ["a", "b"], ["b", "b"], ["b", "a"]]).kappa) < 1e-9);
  assert.deepEqual(parseCsv('id,label\nx,"true, ""drift"""\r\n'), [{ id: "x", label: 'true, "drift"' }]);
});

test("a setting stays tied to its sentence when its folder becomes a package of its own", () => {
  const doc = page("The session TTL is 15 minutes.");
  assert.deepEqual(causes(replay({ "package.json": "{}\n", "core/src/a.js": ttl(900), "README.md": doc }, { "core/package.json": "{}\n" }, { "core/src/a.js": ttl(1800) })), ["drift"]);
});
