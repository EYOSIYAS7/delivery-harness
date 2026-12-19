// Shared reading for the generated write-ups (RELEASES.md, RESULTS.md): the ledger and deliveries files at the
// repository root, and the run each product belonged to. Nothing here is typed by hand into the documents.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface LedgerLine {
  product_id: string;
  order_id: string;
  run_id: string | null;
  stage: string;
  model: string;
  route: string | null;
  tokens: number;
  cost_usd: number;
  cost_kind: string | null;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  outcome: string;
  commit: string | null;
  harness_commit: string | null;
  note: string;
}

export interface DeliveryLine {
  at: string;
  request_id: string;
  kind: string;
  served_by_version: string | null;
  status: string;
  product: string;
}

function readJsonLines<T>(dir: string): Array<T & { file: string }> {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .sort()
    .flatMap((f) =>
      readFileSync(join(dir, f), "utf8")
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => ({ ...(JSON.parse(l) as T), file: f })),
    );
}

export function readLedger(root = "."): LedgerLine[] {
  return readJsonLines<LedgerLine>(join(root, "ledger"));
}

export function readDeliveries(root = "."): DeliveryLine[] {
  return readJsonLines<Omit<DeliveryLine, "product">>(join(root, "deliveries")).map((d) => ({ ...d, product: d.file.replace(/\.jsonl$/, "") }));
}

/**
 * The Sim Hours run of each product. Ledger lines written before Dec 18 carry no run id, so the harness database
 * (orders: product_id, run_id) fills it in when present; otherwise the run stays unknown.
 */
export function runsByProduct(ledger: LedgerLine[], root = "."): Map<string, string> {
  const runs = new Map<string, string>();
  const dbPath = join(root, "workdir", "harness.db");
  if (existsSync(dbPath)) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    for (const r of db.prepare("SELECT product_id, run_id FROM orders WHERE product_id IS NOT NULL").all() as Array<{ product_id: string; run_id: string }>) {
      runs.set(r.product_id, r.run_id);
    }
    db.close();
  }
  for (const l of ledger) if (l.run_id) runs.set(l.product_id, l.run_id);
  return runs;
}

export const usd = (n: number) => `$${n.toFixed(4)}`;
export const seconds = (ms: number) => `${Math.round(ms / 1000)} s`;
