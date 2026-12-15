import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

/**
 * The harness's records on disk, appended as things happen:
 * `ledger/<product_id>.jsonl` (one line per stage run), `conversations/<order_id>.jsonl`
 * (every discovery question and answer) and `molds/<product_id>/<version>.md`.
 */
export class Records {
  constructor(readonly dir: string) {}

  ledgerPath(productId: string): string {
    return join(this.dir, "ledger", `${safeName(productId)}.jsonl`);
  }

  conversationPath(orderId: string): string {
    return join(this.dir, "conversations", `${safeName(orderId)}.jsonl`);
  }

  moldPath(productId: string, moldVersion: string): string {
    return join(this.dir, "molds", safeName(productId), `${safeName(moldVersion)}.md`);
  }

  /** A path inside the records folder, as the records refer to each other. */
  relative(path: string): string {
    return relative(this.dir, path);
  }

  appendLedger(productId: string, line: LedgerLine): void {
    appendJsonLine(this.ledgerPath(productId), line);
  }

  appendConversation(orderId: string, line: ConversationLine): void {
    appendJsonLine(this.conversationPath(orderId), line);
  }

  readConversation(orderId: string): ConversationLine[] {
    return readJsonLines(this.conversationPath(orderId)) as ConversationLine[];
  }

  writeMold(productId: string, moldVersion: string, markdown: string): string {
    const path = this.moldPath(productId, moldVersion);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, markdown);
    return path;
  }
}

/** One stage run, as the ledger records it. */
export interface LedgerLine {
  product_id: string;
  order_id: string;
  stage: string;
  harness: string;
  model: string;
  tokens: number;
  cost_usd: number;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  outcome: "passed" | "failed";
  commit: string;
  note: string;
}

export type ConversationLine =
  | { type: "question"; at: string; order_id: string; question_id: string; persona_id: string; question: string }
  | { type: "answer"; at: string; order_id: string; question_id: string; persona_id: string; answer: string }
  | { type: "error"; at: string; order_id: string; question_id: string; persona_id: string; error: string };

function appendJsonLine(path: string, line: object): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(line)}\n`);
}

function readJsonLines(path: string): unknown[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as unknown);
}

/**
 * Ids come from Sim Hours; keep each to one safe path segment. Letters, digits, "_" and "-"
 * stay; every other byte becomes "%" and two hex digits, so different ids never share a file.
 */
export function safeName(id: string): string {
  let name = "";
  for (const byte of Buffer.from(id, "utf8")) {
    const ch = String.fromCharCode(byte);
    name += /[A-Za-z0-9_-]/.test(ch) ? ch : `%${byte.toString(16).padStart(2, "0")}`;
  }
  return name;
}
