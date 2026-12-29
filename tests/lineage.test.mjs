import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { lineage, swapped } from "../node/lineage.mjs";
import { writeProject, DRIFT, cleanup, repoWithHistory, git } from "./helpers/project.mjs";
const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "kintsugi.mjs");
const dirs = [];
after(() => dirs.forEach(cleanup));
const repo = (...steps) => { const d = repoWithHistory(steps.map((files, i) => ({ date: `2024-0${i + 1}-01T00:00:00Z`, message: `step ${i + 1}`, files }))); dirs.push(d); return d; };
const doc = (n) => `# Notes\n\nWe hang up on quiet peers after ${n} beats.\n`, code = (n, other = 7) => `const LIMIT = ${n};\nconst other = ${other};\n`;

test("swapped: exactly one figure changed and nothing else", () => {
  assert.deepEqual(swapped("a 5 b 6", "a 5 b 60"), { index: 1, from: "6", to: "60" });
  assert.equal(swapped("a 5 b 6", "a 7 b 60"), null);
  assert.equal(swapped("a 5", "b 6"), null);
  assert.deepEqual(swapped("x = 1_000", "x = 2_000"), { index: 0, from: "1000", to: "2000" });
});

test("lineage: a commit that moves both lines ties them without a shared name; the one left behind is reported", async () => {
  const l = await lineage(repo({ "a.js": code(30), "guide.md": doc(30) }, { "a.js": code(60), "guide.md": doc(60) }, { "a.js": code(90) }));
  assert.equal(l.alive, 1);
  assert.equal(l.apart.length, 1);
  assert.equal(l.apart[0].behind, "doc");
  assert.deepEqual([l.apart[0].doc.path, l.apart[0].doc.line, l.apart[0].doc.value, l.apart[0].code.value], ["guide.md", 2, "60", "90"]);
});

test("lineage: quiet when the pair still agrees, when both moved on to different values, and when two code lines moved", async () => {
  const agree = await lineage(repo({ "a.js": code(30), "guide.md": doc(30) }, { "a.js": code(60), "guide.md": doc(60) }));
  assert.deepEqual([agree.alive, agree.agree, agree.apart.length], [1, 1, 0]);
  const both = await lineage(repo({ "a.js": code(30), "guide.md": doc(30) }, { "a.js": code(60), "guide.md": doc(60) }, { "a.js": code(90) }, { "guide.md": doc(70) }));
  assert.deepEqual([both.alive, both.agree, both.apart.length], [1, 0, 0]);
  const two = await lineage(repo({ "a.js": code(30, 30), "guide.md": doc(30) }, { "a.js": code(60, 60), "guide.md": doc(60) }, { "a.js": code(90, 60) }));
  assert.equal(two.alive, 0, "two code partners prove nothing");
});

test("lineage: the command is a hint behind --experimental and never fails a build", () => {
  const d = repo({ "a.js": code(30), "guide.md": doc(30) }, { "a.js": code(60), "guide.md": doc(60) }, { "a.js": code(90) });
  const run = (...a) => spawnSync(process.execPath, [BIN, ...a], { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
  assert.equal(run("lineage", d).status, 2);
  const r = run("lineage", d, "--experimental");
  assert.equal(r.status, 0);
  assert.match(r.stdout, /left behind\? guide\.md:3  still 60, but a\.js:1 is 90 now/);
  assert.equal(JSON.parse(run("lineage", d, "--experimental", "--json").stdout).apart.length, 1);
});
