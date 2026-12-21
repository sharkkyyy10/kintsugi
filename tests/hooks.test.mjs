// The commit hooks must refuse a blocked term wherever it sits, including deep inside a large change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, copyFileSync, chmodSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const git = (dir, ...args) => spawnSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, HOME: dir, GIT_CONFIG_NOSYSTEM: "1" } });

function repo() {
  const dir = mkdtempSync(join(tmpdir(), "kintsugi-hooks-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.com"); git(dir, "config", "user.name", "t");
  mkdirSync(join(dir, "hooks"));
  for (const h of ["pre-commit", "commit-msg"]) { copyFileSync(join(ROOT, "scripts/hooks", h), join(dir, "hooks", h)); chmodSync(join(dir, "hooks", h), 0o755); }
  git(dir, "config", "core.hooksPath", "hooks");
  writeFileSync(join(dir, ".git/info/blocked-terms"), "zebra-crossing-term\n");
  return dir;
}

for (const where of ["first", "last"]) test(`pre-commit refuses a blocked term at the ${where} line of a 600 KB change`, () => {
  const dir = repo();
  try {
    const filler = Array.from({ length: 40000 }, (_, i) => `line ${i} with ordinary text`).join("\n");
    writeFileSync(join(dir, "big.txt"), where === "first" ? "repo: zebra-crossing-term\n" + filler : filler + "\nrepo: zebra-crossing-term\n");
    git(dir, "add", "big.txt");
    const r = git(dir, "commit", "-qm", "big change");
    assert.notEqual(r.status, 0, "the commit must be refused");
    assert.match(r.stderr, /blocked term/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("pre-commit lets an ordinary large change through", () => {
  const dir = repo();
  try {
    writeFileSync(join(dir, "big.txt"), Array.from({ length: 20000 }, (_, i) => `line ${i}`).join("\n"));
    git(dir, "add", "big.txt");
    assert.equal(git(dir, "commit", "-qm", "big change").status, 0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
