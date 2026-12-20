import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFile, classify } from "../core/extract.mjs";
import { evalExpr } from "../core/extract-code.mjs";

const facts = (path, text) => extractFile({ path, text }).facts;
const claims = (path, text) => extractFile({ path, text }).claims;

test("duration constructors across languages", () => {
  assert.equal(evalExpr("30 * time.Second").seconds, 30);
  assert.equal(evalExpr("time.Duration(5) * time.Minute").seconds, 300);
  assert.equal(evalExpr("Duration::from_secs(15 * 60)").seconds, 900);
  assert.equal(evalExpr("Duration.ofMinutes(15)").seconds, 900);
  assert.equal(evalExpr("TimeSpan.FromHours(2)").seconds, 7200);
  assert.equal(evalExpr("timedelta(minutes=15, seconds=30)").seconds, 930);
  assert.equal(evalExpr("TimeUnit.MINUTES.toMillis(15)").seconds, 900);
  assert.equal(evalExpr("10 * MINUTE", { MINUTE: 60 }).value, 600);
  assert.equal(evalExpr("unknown(3)"), null);
});

test("code constants, env defaults and unit suffixes", () => {
  const f = facts("src/a.ts", "export const SESSION_TTL_MS = 15 * 60 * 1000;\nconst port = process.env.PORT || 3000;\nconst MAX_UPLOAD_SIZE = \"5MB\";\n");
  const byKey = Object.fromEntries(f.map((x) => [x.key, x]));
  assert.equal(byKey.SESSION_TTL_MS.kind, "time");
  assert.equal(byKey.SESSION_TTL_MS.lo, 900);
  assert.equal(byKey.PORT.lo, 3000);
  assert.equal(byKey.MAX_UPLOAD_SIZE.kind, "data");
  assert.equal(byKey.MAX_UPLOAD_SIZE.role, "max");
});

test("python fields, go const blocks, rust and c", () => {
  assert.equal(facts("a.py", "class C:\n    timeout: int = 30\n")[0].key, "timeout");
  assert.equal(facts("a.go", "const (\n\tRequestTimeout = 30 * time.Second\n)\n")[0].lo, 30);
  assert.equal(facts("a.rs", "pub const IDLE_TIMEOUT: Duration = Duration::from_secs(90);\n")[0].lo, 90);
  assert.equal(facts("a.h", "#define MAX_CONNECTIONS 64\n")[0].lo, 64);
});

test("comments are prose, linked to the definition beside them", () => {
  const c = claims("a.js", "const MAX_RETRIES = 3; // retry up to 5 times\n");
  assert.equal(c.length, 1);
  assert.equal(c[0].adjacentKey, "MAX_RETRIES");
  assert.equal(c[0].rel, "<=");
});

test("markdown: relations, hedges, ranges, tables, skips", () => {
  const c = claims("README.md", [
    "Uploads are limited to 10 MB.",
    "It takes about 30 seconds.",
    "Workers restart between 5 and 10 minutes.",
    "For example, set it to 60 seconds.",
    "This was changed from 10 seconds in v2.",
    "Released in 2021.",
    "",
    "| Option | Default |",
    "| --- | --- |",
    "| `timeout` | `30s` |",
    "",
    "```",
    "const x = 99;",
    "```",
  ].join("\n"));
  const by = (raw) => c.find((x) => x.raw === raw);
  assert.equal(by("10 MB").rel, "<=");
  assert.ok(by("30 seconds").hi > 30 && by("30 seconds").lo < 30, "hedged claim widens");
  assert.equal(c.find((x) => x.rel === "range").lo, 300);
  assert.equal(by("`30s`") || c.find((x) => x.explicitKey === "timeout") ? true : false, true);
  assert.equal(c.some((x) => x.raw === "60 seconds"), false, "examples are skipped");
  assert.equal(c.some((x) => x.raw === "10 seconds"), false, "history is skipped");
  assert.equal(c.some((x) => x.raw === "2021"), false, "years are not quantities");
  assert.equal(c.some((x) => x.raw === "99"), false, "code fences are skipped");
});

test("runtime requirements and manifests", () => {
  const c = claims("README.md", "Requires Node.js 18 or later.\n");
  assert.equal(c[0].explicitKey, "runtime.node.min");
  const f = facts("package.json", '{"engines":{"node":">=22.13"}}');
  assert.equal(f[0].qkey, "runtime.node.min");
  const ci = facts(".github/workflows/ci.yml", "jobs:\n  t:\n    strategy:\n      matrix:\n        node-version: [18, 20.x]\n");
  assert.equal(ci.length, 2);
  assert.equal(facts("Dockerfile", "FROM node:20-alpine\n")[0].versionRole, "used");
});

test("frontmatter, inline fields, LaTeX siunitx", () => {
  const c = claims("notes/n.md", "---\ntitle: x\nsession-ttl: 20 min\n---\nretry-limit:: 4\n");
  assert.deepEqual(c.map((x) => x.explicitKey).sort(), ["retry-limit", "session-ttl"]);
  const t = claims("paper.tex", "We train for \\SI{3}{\\hour} % 12 h ignored\n");
  assert.equal(t.length, 1);
  assert.equal(t[0].lo, 10800);
});

test("classification skips secrets, lockfiles, history and tests", () => {
  assert.equal(classify(".env").type, "skip");
  assert.equal(classify(".env.example").type, "env");
  assert.equal(classify("package-lock.json").type, "skip");
  assert.equal(classify("CHANGELOG.md").type, "skip");
  assert.equal(classify("src/a.test.ts").type, "skip");
  assert.equal(classify("node_modules/x/README.md").type, "skip");
  assert.equal(classify("docs/guide.md").cls, "doc");
  assert.equal(classify("vault/idea.md").cls, "note");
});

test("powers are not amounts, bold figures are", async () => {
  const { findMentions } = await import("../core/extract-prose.mjs");
  assert.equal(findMentions("It is **15 minutes**.").length, 1);
  assert.equal(findMentions("The limit is 2**31 or 2^31.").length, 0);
});
