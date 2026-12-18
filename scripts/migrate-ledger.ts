// Brings ledger lines written before the settled shape (issue 01) up to it, in place and idempotently:
//   node scripts/migrate-ledger.ts [ledger-folder]        (default: ./ledger)
// An old line's `commit` was the harness commit and its `product_commit` the product's; now `commit` is the product's and
// `harness_commit` the harness's. Fields the interim harness never recorded (route, the token split, the kind of cost, run,
// issue) are null: nothing is invented, and `tokens` stays the total it always was.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ORDER = [
  "product_id", "order_id", "run_id", "stage", "harness", "model", "route", "tokens", "tokens_in", "tokens_out", "cost_usd", "cost_kind",
  "started_at", "finished_at", "duration_ms", "outcome", "commit", "harness_commit", "issue", "note",
];

export function migrateLine(line: Record<string, unknown>): Record<string, unknown> {
  // Already in the settled shape: only the field order is made the same.
  const settled = "harness_commit" in line;
  const full: Record<string, unknown> = settled
    ? { ...line }
    : { ...line, harness_commit: line.commit, commit: line.product_commit ?? null };
  delete full.product_commit;
  return Object.fromEntries(ORDER.map((k) => [k, full[k] ?? null]));
}

export function migrateFile(path: string): number {
  const lines = readFileSync(path, "utf8").split("\n").filter(Boolean);
  const out = lines.map((l) => JSON.stringify(migrateLine(JSON.parse(l) as Record<string, unknown>)));
  writeFileSync(path, `${out.join("\n")}\n`);
  return out.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] ?? "ledger";
  if (!existsSync(dir)) throw new Error(`no ledger folder at ${dir}`);
  let total = 0;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".jsonl"))) total += migrateFile(join(dir, f));
  console.log(`migrated ${total} ledger lines in ${dir}`);
}
