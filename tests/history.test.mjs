import { test, after } from "node:test";
import assert from "node:assert/strict";
import { repoWithHistory, cleanup, git } from "./helpers/project.mjs";
import { chronofold, dateFlags, halfLife, repairs } from "../node/history.mjs";
import { Workspace } from "../node/workspace.mjs";
import { blobId } from "../node/git.mjs";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const ts = (s) => `${s}T10:00:00+00:00`;
const dir = repoWithHistory([
  { date: ts("2025-01-01"), message: "init", files: { "src/auth.ts": "export const SESSION_TTL_MS = 30 * 60 * 1000;\nexport const MAX_RETRIES = 3;\n", "README.md": "# App\n\nSessions expire after 30 minutes. The client will retry at most 3 times.\n" } },
  { date: ts("2025-03-01"), message: "shorter sessions", files: { "src/auth.ts": "export const SESSION_TTL_MS = 15 * 60 * 1000;\nexport const MAX_RETRIES = 3;\n" } },
  { date: ts("2025-04-01"), message: "docs tweak", files: { "README.md": "# App\n\nSessions expire after 30 minutes. The client will retry at most 3 times.\n\nRetries back off.\n" } },
  { date: ts("2025-05-01"), message: "more retries", files: { "src/auth.ts": "export const SESSION_TTL_MS = 15 * 60 * 1000;\nexport const MAX_RETRIES = 5;\n" } },
  { date: ts("2025-06-01"), message: "fix session docs", files: { "README.md": "# App\n\nSessions expire after 15 minutes. The client will retry at most 3 times.\n\nRetries back off.\n" } },
  { date: ts("2025-06-02"), message: "rename", files: { "README.md": null, "docs/README.md": "# App\n\nSessions expire after 15 minutes. The client will retry at most 3 times.\n\nRetries back off.\n" } },
]);
after(() => cleanup(dir));

test("blob ids match git", () => {
  const sha = git(dir, "hash-object", "src/auth.ts").trim();
  assert.equal(new Workspace(dir).load().files.get("src/auth.ts").blob, sha);
  assert.equal(blobId("hello\n"), "ce013625030ba8dba906f756967f9e9ca394464a");
});

test("chronofold dates the drift to the commit that caused it", () => {
  const tl = chronofold(dir);
  assert.equal(tl.commits.length, 6);
  const flags = dateFlags(tl);
  const retry = flags.find((f) => /retry at most/.test(f.sentence));
  assert.ok(retry, "retry claim is false at HEAD");
  assert.equal(retry.subject, "more retries");
  assert.equal(retry.kind, "drifted");
  assert.equal(retry.factsBefore, "MAX_RETRIES=3@src/auth.ts");
  assert.equal(retry.factsAfter, "MAX_RETRIES=5@src/auth.ts");
  assert.equal(flags.some((f) => /Sessions/.test(f.sentence)), false, "the session claim was repaired");
});

test("truth half-life and repair lead time", () => {
  const tl = chronofold(dir);
  const hl = halfLife(tl);
  assert.equal(hl.events, 2, "two claims went false with their text unchanged");
  assert.equal(Math.round(hl.median), 59);
  const rp = repairs(tl);
  const fix = rp.find((x) => x.subject === "fix session docs");
  assert.ok(fix && fix.flaggedBefore && fix.nowOk);
  assert.equal(fix.leadDays, 92, "flagged 92 days before a human fixed it");
});

test("staged snapshot reads the index, not the working tree", () => {
  writeFileSync(join(dir, "docs/README.md"), "Sessions expire after 99 minutes.\n");
  git(dir, "add", "docs/README.md");
  writeFileSync(join(dir, "docs/README.md"), "Sessions expire after 15 minutes.\n");
  const staged = new Workspace(dir).loadRev(":").analyze();
  assert.ok(staged.diagnostics.some((d) => /99 minutes/.test(d.message)));
  const worktree = new Workspace(dir).load().analyze();
  assert.equal(worktree.diagnostics.some((d) => /99 minutes/.test(d.message)), false);
  git(dir, "reset", "-q", "--hard");
});
