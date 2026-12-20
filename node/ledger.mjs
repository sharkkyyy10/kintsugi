// The knower ledger on disk: fractures (per model), agent watermarks, and remembered facts.
// Stored inside the git directory (.git/kintsugi/ledger.json) so it is never committed; outside a
// repository it lives in .kintsugi/ledger.json. No secrets are ever written here.
import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { gitText, isRepo, repoTop } from "./git.mjs";

export function ledgerPath(root) {
  if (process.env.KINTSUGI_LEDGER) return resolve(process.env.KINTSUGI_LEDGER);
  if (isRepo(root)) {
    const top = repoTop(root);
    const gitDir = resolve(top, gitText(top, ["rev-parse", "--git-dir"]).trim());
    return join(gitDir, "kintsugi", "ledger.json");
  }
  return join(resolve(root), ".kintsugi", "ledger.json");
}

export class Ledger {
  constructor(file) {
    this.file = file;
    this.data = { version: 1, fractures: [], agents: {}, memories: [] };
    if (existsSync(file)) {
      try { this.data = { ...this.data, ...JSON.parse(readFileSync(file, "utf8")) }; } catch { /* a damaged ledger starts fresh */ }
    }
  }

  static open(root) { return new Ledger(ledgerPath(root)); }

  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 1) + "\n");
    renameSync(tmp, this.file);
  }

  /** Record a mended crack for a model. Duplicates (same model, quantity, said) only bump the count. */
  fracture(model, seam, at = Date.now()) {
    const hit = this.data.fractures.find((f) => f.model === model && f.qkey === seam.qkey && f.said === seam.said);
    if (hit) { hit.count++; hit.last = at; hit.truth = seam.truth; return hit; }
    const f = { model, qkey: seam.qkey, quantity: seam.quantity, said: seam.said, truth: seam.truth, anatomy: seam.anatomy && seam.anatomy.type, evidence: seam.evidence && seam.evidence[0] || null, count: 1, first: at, last: at };
    this.data.fractures.push(f);
    return f;
  }

  fracturesFor(model) { return this.data.fractures.filter((f) => f.model === model); }

  /** Agent watermarks: what each agent saw, per path (Map serialised as an object). */
  saw(agent, seen) {
    const rec = this.data.agents[agent] || (this.data.agents[agent] = { seen: {} });
    for (const [p, v] of seen) rec.seen[p] = v;
    rec.at = Date.now();
  }

  seenBy(agent) {
    const rec = this.data.agents[agent];
    return new Map(rec ? Object.entries(rec.seen) : []);
  }
}
