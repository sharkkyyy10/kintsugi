#!/usr/bin/env node
// Cohen's kappa for two label sheets. usage: node bench/drift/kappa.mjs a.csv b.csv [--first N | --after N]
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function parseCsv(text) {
  const rows = [[]]; let cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === ",") { rows.at(-1).push(cell); cell = ""; }
    else if (ch === "\n") { rows.at(-1).push(cell.replace(/\r$/, "")); cell = ""; rows.push([]); }
    else cell += ch;
  }
  if (cell || rows.at(-1).length) rows.at(-1).push(cell); else rows.pop();
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h.replace(/^\ufeff/, ""), r[i] ?? ""])));
}

/** Agreement beyond chance over pairs of labels. */
export function kappa(pairs) {
  const n = pairs.length, labels = [...new Set(pairs.flat())];
  if (!n) return { n, agree: 0, kappa: null };
  const agree = pairs.filter(([a, b]) => a === b).length / n;
  const chance = labels.reduce((s, l) => s + (pairs.filter((p) => p[0] === l).length / n) * (pairs.filter((p) => p[1] === l).length / n), 0);
  return { n, agree, kappa: chance === 1 ? 1 : (agree - chance) / (1 - chance) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), flag = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? Number(args[i + 1]) : null; };
  const [A, B] = args.slice(0, 2).map((f) => parseCsv(readFileSync(f, "utf8"))), other = new Map(B.map((r) => [r.id, r]));
  const rows = A.slice(flag("after") ?? 0, flag("first") ?? undefined).filter((r) => r.label && other.get(r.id)?.label), clean = (s) => s.trim().toLowerCase();
  const k = kappa(rows.map((r) => [clean(r.label), clean(other.get(r.id).label)]));
  console.log(`${k.n} rows labelled by both · agreement ${(k.agree * 100).toFixed(1)}% · kappa ${k.kappa === null ? "n/a" : k.kappa.toFixed(3)}`);
  for (const r of rows) if (clean(r.label) !== clean(other.get(r.id).label)) console.log(`  ${r.id}: ${r.label} / ${other.get(r.id).label}`);
}
