// The demo project shown on the home page: small, realistic, and drifted in six places.
export const DEMO = {
  "README.md": `# Ferry

Ferry is a small upload service.

Sessions expire after 30 minutes of inactivity. Uploads are limited to 10 MB.
The server listens on port 8080 and the default log level is \`info\`.
Requires Node.js 18 or later.

The request timeout must be shorter than the session TTL.

| Option | Default | Description |
| --- | --- | --- |
| \`maxRetries\` | 5 | Retries for a failed upload |
`,
  "src/config.ts": `// Sessions last 15 minutes.
export const SESSION_TTL_MS = 15 * 60 * 1000;
export const REQUEST_TIMEOUT_MS = 20 * 60 * 1000;
export const MAX_RETRIES = 3; // retry up to 3 times
export const MAX_UPLOAD_SIZE = "5MB";
export const LOG_LEVEL = "warn";
export const port = Number(process.env.PORT || 3000);
`,
  "config/default.yml": `auth:
  session:
    ttl: 15m
`,
  "package.json": `{
  "name": "ferry",
  "engines": { "node": ">=22.13" }
}
`,
  "notes/ops.md": `During the incident we confirmed the session lifetime is 15 minutes.
`,
};
