// Build throwaway projects (optionally with git history) for tests.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawnSync } from "node:child_process";

export const DRIFT = {
  "src/auth.ts": `// Sessions last 15 minutes.
export const SESSION_TTL_MS = 15 * 60 * 1000;
export const MAX_RETRIES = 3; // retry up to 5 times
export const REQUEST_TIMEOUT = 60_000;
const port = process.env.PORT || 3000;
export const MAX_UPLOAD_SIZE = "5MB";
export const LOG_LEVEL = "warn";
`,
  "config/default.yml": "auth:\n  session:\n    ttl: 15m\n",
  "package.json": `{"name":"demo","engines":{"node":">=22.13"}}\n`,
  ".github/workflows/ci.yml": "jobs:\n  t:\n    strategy:\n      matrix:\n        node-version: [18, 22]\n",
  "README.md": `# Demo

Sessions expire after 30 minutes of inactivity. The server listens on port 8080.
Uploads are limited to 10 MB. The default log level is \`info\`. Requires Node.js 18 or later.
The request timeout must be shorter than the session TTL. Requests time out after 60 seconds.

| Option | Default | Description |
| --- | --- | --- |
| \`maxRetries\` | 3 | retries |
`,
  "notes/a.md": "The cache lifetime is 10 minutes.\n",
  "notes/b.md": "The cache lifetime is 10 minutes, as agreed.\n",
  "notes/c.md": "In practice the cache lifetime is 20 minutes.\n",
};

export function writeProject(files, dir = mkdtempSync(join(tmpdir(), "kintsugi-"))) {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  }
  return dir;
}

export function git(dir, ...args) {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", HOME: dir } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout;
}

/** steps: [{date, message, files:{path:text|null}}] — null deletes. */
export function repoWithHistory(steps) {
  const dir = mkdtempSync(join(tmpdir(), "kintsugi-git-"));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "commit.gpgsign", "false");
  for (const s of steps) {
    for (const [p, text] of Object.entries(s.files)) {
      if (text === null) { rmSync(join(dir, p), { force: true }); continue; }
      mkdirSync(dirname(join(dir, p)), { recursive: true });
      writeFileSync(join(dir, p), text);
    }
    git(dir, "add", "-A");
    const r = spawnSync("git", ["commit", "-q", "-m", s.message], { cwd: dir, encoding: "utf8", env: { ...process.env, HOME: dir, GIT_AUTHOR_DATE: s.date, GIT_COMMITTER_DATE: s.date } });
    if (r.status !== 0) throw new Error(r.stderr);
  }
  return dir;
}

export const cleanup = (dir) => rmSync(dir, { recursive: true, force: true });
