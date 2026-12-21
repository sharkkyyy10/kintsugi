// Each rule here was taught by a real sentence that a naive checker flags wrongly (or misses).
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFile, classify } from "../core/extract.mjs";
import { analyze } from "../core/engine.mjs";

const run = (files) => analyze(Object.entries(files).map(([path, text]) => extractFile({ path, text })));
const loud = (files) => run(files).diagnostics.filter((d) => d.severity !== "info").map((d) => `${d.code}@${d.path}:${d.line + 1}`);
const quiet = (files) => assert.deepEqual(loud(files), []);

test("parser tables and protocol stubs hold no settings (loki: AND = 57425)", () => {
  quiet({ "pkg/syntax/syntax.y.go": "const AND = 57425\n", "docs/a.md": "Steps run in order and 256 is the factor.\n" });
  quiet({ "pkg/pb/metrics.go": "// Code generated from x.proto. DO NOT EDIT.\nconst MaxShards = 4\n", "README.md": "At most 9 shards run.\n" });
  quiet({ "a.go": "const BY = 57370\n", "README.md": "Divide the requests by 6.\n" });
});

test("a sample config, a CI scenario or one deployment does not refute a documented default", () => {
  assert.equal(classify("production/helm/loki/scenarios/default-values.yaml").reason, "example");
  assert.equal(classify("docs/content/reference/static-configuration/file.toml").reason, "example");
  quiet({ "tools/dev/storage/config/loki.yaml": "limits:\n  max_line_size: 65536\n", "docs/a.md": "`max_line_size` (default 256KB) is enforced.\n" });
  quiet({ "config/production.yml": "query_timeout: 10s\n", "README.md": "The default query timeout is 1 minute.\n" });
  assert.deepEqual(loud({ "helm/values.yaml": "gateway:\n  image:\n    tag: v0.15.4\n", "docs/ref.md": "| Key | Description | Default |\n|---|---|---|\n| `gateway.image.tag` | Image tag | `v0.18.0` |\n" }), ["contradicted@docs/ref.md:3"], "a chart's values.yaml does state the defaults");
});

test("a name in front of its own parenthesis owns the figure (loki: min_period, max_period)", () => {
  const files = { "a.go": "const MinPeriod = 100 * time.Millisecond\nconst MaxPeriod = 10 * time.Second\n", "README.md": "Backoff: `min_period` (minimum backoff, default `100ms`), `max_period` (maximum backoff, default `10s`).\n" };
  quiet(files);
  assert.equal(run(files).coverage.checked, 2);
  assert.deepEqual(loud({ ...files, "a.go": files["a.go"].replace("10 *", "30 *") }), ["contradicted@README.md:1"]);
  quiet({ "a.go": "const StreamRateLimit = 3000000\nconst StreamRateLimitBurst = 15000000\n", "README.md": "The defaults are `3MB` for `stream_rate_limit` and `15MB` for `stream_rate_limit_burst`.\n" });
  quiet({ "a.go": "const LogsBatchSize = 1\nconst LogsBatchSizeMax = 20\n", "README.md": "`-logs-batch-size-max` is the upper bound on `-logs-batch-size` (default `20`).\n" });
});

test("a minimum, a maximum and the value itself are three different things", () => {
  quiet({ "a.go": "const MinRetentionPeriod = 24 * time.Hour\n", "README.md": "Other streams keep a `retention_period` of `168h`.\n" });
  quiet({ "a.go": "const MaxExtractThreads = 4\n", "README.md": "`extract_threads` (default 1, max 4) is a catch-up knob.\n" });
  assert.deepEqual(loud({ "a.go": "const MaxRetries = 3\n", "README.md": "Requests are retried up to 5 times.\n" }), ["contradicted@README.md:1"]);
});

test("a lone word names a setting only on a project page or as the default (flask: uWSGI's port 8000)", () => {
  const code = { "src/cli.py": '@click.option("--port", default=5000)\n' };
  quiet({ ...code, "docs/deploying/uwsgi.rst": "The `--http` option starts an HTTP server at 127.0.0.1 port 8000.\n" });
  quiet({ ...code, "README.md": "Note that we need to expose 2 ports here.\n" });
  quiet({ "pkg/config.go": "const Timeout = 900 * time.Second\n", "docs/a.md": "Alloy default timeout: 10 seconds\n" });
  assert.deepEqual(loud({ ...code, "README.md": "The server listens on port 8080.\n" }), ["contradicted@README.md:1"]);
});

test("one tool's flags are not the product's (loki-canary's query_timeout)", () => {
  quiet({ "cmd/loki-canary/main.go": 'f.DurationVar(&c.QueryTimeout, "query-timeout", 10*time.Second, "…")\n', "docs/limits.md": "| Limit | Default |\n|---|---|\n| `query_timeout` | 1 minute |\n" });
});

test("Go flag sets state defaults, by flag name or by struct field under a run-time prefix", () => {
  const r = run({ "pkg/cfg.go": 'f.DurationVar(&cfg.MaxChunkAge, "ingester.max-chunk-age", 2*time.Hour, "…")\nf.IntVar(&cfg.Flush.Workers, prefix+".workers", 16*2, "…")\n' });
  assert.deepEqual(r.facts.map((f) => [f.key, f.lo]), [["ingester.max_chunk_age", 7200], ["Workers", 32]]);
});

test("products in option fallbacks are evaluated whole (bullmq: 512 * 1024)", () => {
  const code = { "src/relay.ts": "this.maxMessageSize = opts.maxMessageSize ?? 512 * 1024;\n" };
  quiet({ ...code, "README.md": "The payload can be up to 512 KiB; change it with the `maxMessageSize` option.\n" });
  assert.equal(run(code).facts[0].lo, 524288);
});

test("a language port's docs are judged by that port (bullmq: python/ and elixir/)", () => {
  quiet({ "python/app/queue.py": "def f(blocking_timeout=10000):\n  pass\n", "elixir/guides/a.md": "| Option | Default |\n|---|---|\n| `blockingTimeout` | 5 s |\n" });
});

test("versions: features, other packages, other releases and legacy jobs are not requirements", () => {
  const pkg = { "package.json": '{"engines":{"node":">=22.24"}}' };
  quiet({ ...pkg, "README.md": "Node.js 22.15.0 and later use their built-in zstd when it is not installed.\n" });
  quiet({ ...pkg, "README.md": "Current `@azure/identity` releases need Node 24.\n" });
  quiet({ "go.mod": "module x\n\ngo 1.25.0\n", "README.md": "Echo v4 requires Go 1.26 or later.\n" });
  quiet({ ...pkg, ".github/workflows/legacy.yml": "jobs:\n  t:\n    strategy:\n      matrix:\n        node-version: [16, 17]\n" });
  quiet({ ...pkg, ".github/workflows/test.yml": "jobs:\n  t:\n    strategy:\n      matrix:\n        node-version: [lts/-1, lts/-2]\n" });
});

test("status codes, list numbers, terms of a sum and costs per item are not settings", () => {
  const code = { "a.go": "const QueryLimit = 100\nconst MaxQueryLength = 721 * time.Hour\nconst BufferPairs = 20000000\n" };
  quiet({ ...code, "README.md": "Over the query limit it fails with HTTP 401 or 403. A blocked query limit returns `202`.\n" });
  quiet({ ...code, "README.md": "`max_query_length`: 721h (30 days + 1 hour)\n" });
  quiet({ ...code, "README.md": "Memory is about 24 B per `buffer_pairs` pair (12 B/pair ×2 scratch).\n" });
});

test("conditions and instructions do not state a value", () => {
  const code = { "values.yaml": "deploymentMode: SimpleScalable\nreplication_factor: 3\n" };
  quiet({ ...code, "README.md": "Only deployed when `deploymentMode` is `Distributed`.\n" });
  quiet({ ...code, "README.md": "Set the replication factor to 1.\n\nIt has a replication factor other than 1.\n" });
});

test("`StatusCode::OK` is a path, not an inline field (axum)", () => {
  quiet({ "docs/a.md": "StatusCode::BAD_REQUEST\n", "docs/b.md": "StatusCode::NOT_FOUND\n", "docs/c.md": "StatusCode::NOT_FOUND\n" });
});

test("tables: rows keep their line even when links were masked, and dotted names are joined (traefik)", () => {
  const r = run({ "values.yaml": "http2:\n  maxConcurrentStreams: 100\n", "docs/a.md": "Intro [x](y).\n\n| Field | Description | Default |\n|---|---|---|\n| `http2.` `maxConcurrentStreams` | See [RFC](http://x) | 250 |\n" });
  assert.deepEqual(r.diagnostics.map((d) => [d.line, d.code]), [[4, "contradicted"]]);
  assert.equal(r.diagnostics[0].fix.newText, "100");
});

test("a sentence copied into two files is one witness", () => {
  const s = "The session TTL is 30 minutes.\n";
  const one = run({ "a.ts": "export const SESSION_TTL_SECONDS = 900;\n", "README.md": s });
  const four = run({ "a.ts": "export const SESSION_TTL_SECONDS = 900;\n", "README.md": s, "docs/a.md": s, "docs/b.md": s, "docs/c.md": s });
  assert.equal(one.diagnostics[0].code, "contradicted");
  assert.ok(four.diagnostics.every((d) => d.code === "contradicted"), "copies do not outvote the code");
});

test("real drift that must stay flagged", () => {
  assert.deepEqual(loud({ "pkg/reader.go": "const fetchMaxBytes = 100_000_000 // 100MiB\n" }), ["contradicted@pkg/reader.go:1"], "loki: 100 MB is not 100 MiB");
  assert.deepEqual(loud({ "tools/gen/config.go": 'f.IntVar(&c.HTTPListenPort, "http-listen-port", 3100, "HTTP port")\n', "tools/gen/README.md": '- `--http-listen-port`: HTTP listen address (default: ":9090")\n' }), ["contradicted@tools/gen/README.md:1"], "loki stream-generator");
});

test("only a plain requirement is a requirement", () => {
  const pkg = { "package.json": '{"engines":{"node":">=20.19"}}' };
  for (const s of ["v3 (Apr 2019): 17x decrease in pkg size; requires Node.js 8.16+", "Piscina supports broadcast communication via BroadcastChannel(Node v18+).", "Node.js 17+: ECONNREFUSED issue with IPv6 and localhost", "From 0.6.1 onward, Node.js 12+ is required.", "msnodesqlv8 6 needs Node.js 18 or later.", "CI tests Node.js 18.x and Node.js 19.x.", "For this reason, Node version 16.14.0 or higher is now required."]) quiet({ ...pkg, "README.md": s + "\n" });
  for (const s of ["Requires Node.js 12 or newer.", "Gunicorn requires Node.js 14 or newer.", "To start using it, install Node.js 18 or above.", "Works in browsers, Deno and Node.js 18+.", "Node.js version 14.x or newer"]) assert.deepEqual(loud({ ...pkg, "README.md": s + "\n" }), ["contradicted@README.md:1"], s);
});

test("a comment that explains a constant does not restate it", () => {
  quiet({ "a.go": "const maxPointers = 126 // the root label is not a pointer, hence the -2 to exclude it\n" });
  quiet({ "a.go": "// scram_iterations defaults to 4096; this ceiling is ~2500x that.\nconst maxScramIterations = 10000000\n" });
  quiet({ "a.go": "// For 10k nodes this will give a max timeout of 120 seconds\nconst MaxTimeoutMult = 6\n" });
  quiet({ "a.go": "const MaxBytesPerCycle = 5000000000 // 5 Gb\n" });
});

test("one class under two module paths, and escaped pipes in a cell (rq, agenda)", () => {
  quiet({ "d.py": "DEFAULT_WORKER_CLASS = 'rq.Worker'\n", "README.md": "`worker_class`: defaults to `rq.worker.Worker`.\n" });
  quiet({ "values.yaml": "strategy: trailing\n", "README.md": "| Option | Type | Default |\n|---|---|---|\n| `strategy` | `'trailing'` \\| `'leading'` | `'trailing'` |\n" });
});

test("histories, tooling folders and expressions are not claims", () => {
  for (const p of ["docs/news/1.x.rst", "docs/whats_new.md", ".changeset/a.md", ".claude/skills/x/SKILL.md", ".c8rc.json", "tsconfig.json"]) assert.equal(classify(p).type, "skip", p);
  quiet({ "a.go": "const MaxIdleConns = 100\n", "README.md": "The default `max_idle_conns` increases from `16` to `100`.\n" });
  quiet({ "a.py": "FAILOVER_DELAY_SECONDS = 12\n", "README.md": "The wait (`failover_attempts` * `failover_delay`) defaults to 120 seconds.\n" });
});

test("a page named after a component is judged by that component (fiber middleware)", () => {
  const mw = { "middleware/csrf/config.go": "var ConfigDefault = Config{\n\tIdleTimeout: 10 * time.Minute,\n}\n", "middleware/session/config.go": "var ConfigDefault = Config{\n\tIdleTimeout: 30 * time.Minute,\n}\n" };
  quiet({ ...mw, "docs/middleware/session.md": "| Property | Default |\n|---|---|\n| IdleTimeout | `30 * time.Minute` |\n\nThe `IdleTimeout` (default 30 minutes) is a sliding window.\n" });
  assert.deepEqual(loud({ ...mw, "docs/middleware/session.md": "The `IdleTimeout` (default 10 minutes) is a sliding window.\n" }), ["contradicted@docs/middleware/session.md:1"]);
});

test("offsets, status codes and shown arithmetic are not settings", () => {
  quiet({ "s.py": "DEFAULT_BROWSER_WAIT_SECONDS = 25\n", "README.md": "The browser wait is clamped to 3 seconds below `--browser-wait`.\n" });
  quiet({ "a.ts": "export const RETRY_AFTER = 30;\n", "README.md": "Past it, the retry after is `503` with `Retry-After`.\n" });
  quiet({ "t.py": "SEEDS_PER_FAMILY = 24\n", "README.md": "Frozen splits: 24 seeds per family (72 instances).\n" });
});

test("a nested README speaks for the manifest beside it, and sample configs are examples", () => {
  quiet({ "pkg/pyproject.toml": '[project]\nrequires-python = ">=3.11"\n', "pkg/router/README.md": "Requires Python 3.14 or later.\n" });
  assert.deepEqual(loud({ "pkg/pyproject.toml": '[project]\nrequires-python = ">=3.11"\n', "pkg/README.md": "Requires Python 3.9 or later.\n" }), ["contradicted@pkg/README.md:1"]);
  assert.equal(classify("sample_conf/config.json").reason, "example");
});

test("an admonition marker is not part of the sentence (gunicorn: !!! note)", () => {
  const files = { "pyproject.toml": '[project]\nrequires-python = ">=3.10"\n', "docs/content/install.md": "# Installation\n\n!!! note\n    Gunicorn requires **Python 3.12 or newer**.\n" };
  assert.deepEqual(loud(files), ["contradicted@docs/content/install.md:4"]);
  assert.deepEqual(loud({ ...files, "docs/content/install.md": "> [!NOTE]\n> Gunicorn requires Python 3.12 or newer.\n" }), ["contradicted@docs/content/install.md:2"]);
});

test("release lines, units named in words and basis points (libtmux, rrule, solana-go)", () => {
  quiet({ "pyproject.toml": '[project]\nrequires-python = ">=3.11"\n', "README.md": "Python 2.x: `v0.8.x`\n" });
  quiet({ "src/date.ts": "// Number of milliseconds of one day\nexport const ONE_DAY = 1000 * 60 * 60 * 24;\n" });
  quiet({ "fee.go": "// MaxFeeBasisPoints is the maximum possible fee in basis points: 100%.\nconst MaxFeeBasisPoints = 10000\n" });
});

test("a contributor's toolchain is not the user's requirement, and a noun phrase does not refute code (nport, alloy-scenarios)", () => {
  quiet({ "package.json": '{"engines":{"node":">=22.12"}}', "README.md": "# nport\n\n## Contributing\n\nYou need Node 24 or later and rustup.\n" });
  quiet({ "alloy-clustering/prom-config.yaml": "global:\n  scrape_interval: 15s\n", "cloudwatch-metrics/prom-config.yaml": "global:\n  evaluation_interval: 15s\n", "cloudwatch-metrics/README.md": "Alloy runs the exporter, scrapes every 60 seconds, and remote-writes to Prometheus.\n" });
});
