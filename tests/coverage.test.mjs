// P3 coverage levers, each built from the shape of a real option definition.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFile } from "../core/extract.mjs";
import { analyze } from "../core/engine.mjs";

const run = (files) => analyze(Object.entries(files).map(([path, text]) => extractFile({ path, text })));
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
  assert.deepEqual(loud(run({ "src/a.js": doc, "src/b.js": "const DEFAULTS = { retries: 5 };\n" })), ["contradicted@src/a.js:3"]);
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
