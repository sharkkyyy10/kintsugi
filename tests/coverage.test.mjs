// P3 coverage levers, each built from the shape of a real option definition.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFile, classify } from "../core/extract.mjs";
import { analyze } from "../core/engine.mjs";

const run = (files) => analyze(Object.entries(files).map(([path, text]) => extractFile({ path, text })));
const quiet = (files) => assert.deepEqual(loud(run(files)), []);
const loud = (r) => r.diagnostics.filter((d) => d.severity !== "info").map((d) => `${d.code}@${d.path}:${d.line + 1}`);

test("JSDoc @default above a property is a keyed claim, checked against the default in code", () => {
  const types = "export interface Options {\n  /**\n   * How long to wait, in milliseconds.\n   * @default 10000\n   */\n  connectTimeout?: number;\n}\n";
  const ok = run({ "src/types.ts": types, "src/client.ts": "const defaults = { connectTimeout: 10000 };\n" });
  assert.deepEqual(loud(ok), []);
  assert.equal(ok.coverage.checked, 1);
  assert.deepEqual(loud(run({ "src/types.ts": types, "src/client.ts": "const defaults = { connectTimeout: 30000 };\n" })), ["contradicted@src/types.ts:4"]);
});

test("@param [opts.timeout=3000] states a default", () => {
  const doc = "/**\n * @param {object} opts\n * @param {number} [opts.retries=3] how often to retry\n */\nexport function f(opts) {}\n";
  assert.deepEqual(loud(run({ "src/a.js": doc + "const DEFAULTS = { retries: 5 };\n" })), ["contradicted@src/a.js:3"]);
  assert.deepEqual(loud(run({ "src/a.js": doc, "src/b.js": "const DEFAULTS = { retries: 5 };\n" })), [], "another file's default belongs to another function");
});

test("Python docstrings in three styles state defaults (sphinx, Google, NumPy)", () => {
  for (const body of ['    :param timeout: Seconds to wait (default: 30).', '    Args:\n        timeout (int): Seconds to wait. Defaults to 30.', '    Parameters\n    ----------\n    timeout : int, default 30']) {
    const code = `def connect(host, timeout=60):\n    """Connect.\n\n${body}\n    """\n`;
    const r = run({ "pkg/conn.py": code });
    assert.equal(loud(r).length, 1, body);
    assert.equal(loud(run({ "pkg/conn.py": code.replace("timeout=60", "timeout=30") })).length, 0, body);
  }
});

test("declared defaults: JSON Schema, Go struct tags, pydantic fields, multi-line argparse", () => {
  const schema = { "schema/config.json": '{"properties": {"timeout": {"type": "integer", "default": 30}}}' };
  assert.equal(run(schema).facts.find((f) => f.key === "timeout").lo, 30);
  const tags = run({ "cfg.go": 'type Config struct {\n\tMaxChunkAge time.Duration `yaml:"max_chunk_age" default:"2h"`\n}\n' });
  assert.equal(tags.facts.find((f) => f.key === "max_chunk_age").lo, 7200);
  const py = run({ "app/settings.py": "class S(BaseModel):\n    pool_size: int = Field(default=10, ge=1)\n", "app/cli.py": 'p.add_argument(\n    "--workers",\n    type=int,\n    default=4,\n)\n' });
  assert.deepEqual(py.facts.map((f) => [f.key, f.lo]).sort(), [["pool_size", 10], ["workers", 4]]);
  assert.deepEqual(loud(run({ ...schema, "README.md": "| Option | Default |\n|---|---|\n| `timeout` | 60 |\n" })), ["contradicted@README.md:3"]);
});

test("docstring defaults are read as written and judged by their own function (rq, kafka-python, bottle, synckit)", () => {
  const rq = "def enqueue(job_class=None, timeout=180):\n    \"\"\"Enqueue.\n\n    Args:\n        job_class (Optional[Job], optional): The job class. Defaults to None.\n        timeout (int): Seconds. Defaults to 180.\n    \"\"\"\n";
  assert.deepEqual(loud(run({ "rq/queue.py": rq, "rq/defaults.py": "DEFAULT_JOB_CLASS = 'rq.job.Job'\nDEFAULT_TIMEOUT = 60\n" })), [], "None is not a value; another module's default is not this function's");
  const kp = "class C:\n    \"\"\"\n    Args:\n        isolation_level (str): Configure isolation. Default: 'read_uncommitted'\n    \"\"\"\n    DEFAULT_CONFIG = {\n        'isolation_level': 'read_uncommitted',\n    }\n";
  assert.deepEqual(loud(run({ "kafka/consumer/group.py": kp })), [], "underscores stay in names");
  const bottle = "def copy(fp, chunk_size=2**16):\n    \"\"\"\n    :param chunk_size: Bytes to read at a time. (default: 64kb)\n    \"\"\"\n";
  assert.deepEqual(loud(run({ "bottle.py": bottle })), [], "2**16 is 64 KiB");
  const sk = "export interface Opts {\n  /** @default 10 * 1024 * 1024 (10 MB) */\n  sizeThresholdBytes?: number;\n}\n";
  assert.deepEqual(loud(run({ "sdk/src/types.ts": sk, "sdk/src/sched.ts": "const DEFAULT_OPTIONS = { sizeThresholdBytes: 10 * 1024 * 1024 };\n" })), []);
});

test("unit constants, per-context tables and loose rules stay quiet (aio-pika, GraphRAG-SDK, pyftpdlib)", () => {
  quiet({ "aio_pika/abc.py": "MILLISECONDS = 1000\n", "docs/url.md": "A sensible default value recommended by the RFC is `0.25` (250 milliseconds).\n" });
  quiet({ "pkg/specs.py": "def search(top_k=8):\n    pass\n", "docs/ref.md": "| Option | Where | Default |\n|---|---|---|\n| `top_k` | chunks | `5` |\n| `top_k` | relationships | `15` |\n" });
  quiet({ "pyftpdlib/__main__.py": "DEFAULT_PORT = 2121\n", "docs/faqs.rst": "FTP servers bind on port 21 by default, and only root can bind such ports.\n" });
});

// Second independent review; each input is the reviewer's counter-example.
test("review 2: units and products in documented and declared defaults", () => {
  const ts = (v) => `export interface O {\n  /** @default ${v} */\n  requestTimeout?: number;\n}\n`;
  const claims = (v) => extractFile({ path: "src/o.ts", text: ts(v) }).claims.filter((c) => c.explicitKey === "requestTimeout");
  assert.equal(claims("100 milliseconds")[0].lo, 0.1, "milliseconds, not minutes");
  assert.equal(claims("30 * 1000")[0].lo, 30000);
  const js = run({ "src/d.js": 'const defaults = { pattern: "*.json", timeout: 1000 * 0.5, factor: 2 * 1.5 };\n' });
  assert.equal(js.facts.find((f) => f.key === "timeout").lo, 500, "1000 * 0.5 is 500");
  assert.equal(js.facts.find((f) => f.key === "factor").lo, 3, "2 * 1.5 is 3");
  assert.ok(!js.facts.some((f) => String(f.value ?? f.lo) === "NaN"), "a quoted *.json is not multiplied");
  const py = run({ "app/s.py": "class S(BaseModel):\n    timeout: int = Field(default=30 * 60)\n" });
  assert.equal(py.facts.find((f) => f.key === "timeout").lo, 1800);
  const q = run({ "app/s.py": 'class S(BaseModel):\n    mode: str = Field(default="fast")\n' }).facts.find((f) => f.key === "mode");
  assert.equal('class S(BaseModel):\n    mode: str = Field(default="fast")\n'.slice(q.start, q.end), "fast", "the span is the value, not its quote");
});

test("review 2: bounds, ratios, wildcards and magnitude words", async () => {
  const { findMentions } = await import("../core/extract-prose.mjs");
  assert.deepEqual(findMentions("The timeout is two thousand.").map((m) => m.value), [], "two thousand is not 2");
  assert.deepEqual(loud(run({ "a.go": "const MinTimeout = 5 * time.Second\nconst MaxTimeout = 60 * time.Second\n", "README.md": "The timeout is at least 5 seconds and at most 30 seconds.\n" })).length, 0, "two bounds in one sentence each find their own constant (and two figures keep it information)");
  assert.equal(run({ "a.go": "const MaxTimeout = 60 * time.Second\n", "README.md": "Passing `*` allows a max timeout of 30 seconds.\n" }).diagnostics.length, 1, "a wildcard does not hide the figure after it");
  quiet({ "a.py": "BASIS_POINTS_FEE = 12.5\n", "README.md": "The basis points fee is 50%.\n" });
});

test("a default whose name a doc uses is checked, even when the name does not look like a quantity", () => {
  const code = { "pkg/core.py": "def pipe(items, assign='content', strategy='fifo'):\n    pass\n" };
  assert.deepEqual(loud(run({ ...code, "README.md": "`assign` defaults to `title`.\n" })), ["contradicted@README.md:1"]);
  assert.ok(!run(code).facts.some((f) => f.key === "assign"), "unnamed by any doc, such a default is not a fact at all");
});

test("labelling round: phrases, cut values, type tests, neighbours and conditions are not defaults", () => {
  const kp = "def describe(config_filter='modified'):\n    \"\"\"\n    Args:\n        config_filter (str): Modified returns only keys that have\n            non-default values. Default: Modified.\n    \"\"\"\n";
  quiet({ "kafka/admin/_configs.py": kp });
  quiet({ "src/v.ts": "export interface O {\n  /** @default all formats */\n  format?: string;\n}\nconst DEFAULTS = { format: 'equalsOnly' };\n" });
  const meza = "def f(crs='urn:ogc:def:crs:OGC:1.3:CRS84'):\n    \"\"\"\n    :param crs: Reference system (default: urn:ogc:def:crs:OGC:1.3:CRS84).\n    \"\"\"\n";
  quiet({ "meza/convert.py": meza });
  assert.equal(classify("types/index.tst.ts").type, "skip");
  quiet({ "pkg/market.ts": "export interface Q {\n  /** @default 7 */\n  days?: number;\n}\n", "pkg/chip.ts": "export function chip(days = 90) {}\n" });
  quiet({ "tqdm/std.py": "def tqdm(unit_divisor=1000):\n    pass\n", "README.rst": "If true, will count bytes, and default ``unit_scale`` to True, ``unit_divisor`` to 1024.\n" });
});

test("fix round: plain snake_case names state their defaults, and list-item conditions are conditions", () => {
  const code = { "pkg/cfg.py": "def connect(read_timeout_ms=5000):\n    pass\n" };
  const r = run({ ...code, "README.md": "- **read_timeout_ms** (default: 3000) — how long to wait for a reply.\n" });
  assert.deepEqual(loud(r), ["contradicted@README.md:1"]);
  assert.equal(r.diagnostics[0].fix.newText, "5000", "the repair writes the author's bare number, in milliseconds");
  quiet({ ...code, "README.md": "- **read_timeout_ms** (default: 5000) — how long to wait for a reply.\n" });
  quiet({ "tqdm/std.py": "def tqdm(unit_divisor=1000):\n    pass\n", "README.rst": "* bytes  : bool, optional\n    If true, will count bytes, and default ``unit_scale`` to True, ``unit_divisor`` to 1024.\n" });
});
