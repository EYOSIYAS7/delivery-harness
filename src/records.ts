import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

/**
 * The harness's records on disk, appended as things happen. Under the repository root (`dir`), where Final 3 names them:
 * `ledger/<product_id>.jsonl` (one line per stage run), `conversations/<run_id>/<order_id>.jsonl`
 * (every discovery question and answer), `deliveries/<product_id>.jsonl`, `molds/<product_id>/<version>.{json,md}`,
 * `policies/` (a version's policies, for the reference desk), `world/<run_id>/<name>.json` (what the world answered:
 * its tool lists, `view`, the smoke test's reads; never a token or URL) and `webhooks/<product_id>.jsonl` (each verified
 * webhook to the app). Under `runs/`: `builds/` (what each build left), `checks/` (the examiner's cases and each gate's
 * report), `changes/` (each change order's time and cost) and `relay/items.jsonl` (each relay inbox item, redacted).
 */
export class Records {
  constructor(readonly dir: string) {}

  /** Records of one run's work that are not among the named folders. */
  get runsDir(): string {
    return join(this.dir, "runs");
  }

  ledgerPath(productId: string): string {
    return join(this.dir, "ledger", `${safeName(productId)}.jsonl`);
  }

  /** Per run: Sim Hours reuses `order_id` across runs, and each run's discovery asks afresh (ADR 0007). */
  conversationPath(runId: string, orderId: string): string {
    return join(this.dir, "conversations", safeName(runId), `${safeName(orderId)}.jsonl`);
  }

  moldPath(productId: string, moldVersion: string): string {
    return join(this.dir, "molds", safeName(productId), `${safeName(moldVersion)}.md`);
  }

  /** The mold versions a product has, oldest first (`v1`, `v2`, …). */
  moldVersions(productId: string): string[] {
    const dir = join(this.dir, "molds", safeName(productId));
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((f) => /^v\d+\.json$/.test(f))
      .map((f) => f.replace(/\.json$/, ""))
      .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  }

  moldJsonPath(productId: string, moldVersion: string): string {
    return join(this.dir, "molds", safeName(productId), `${safeName(moldVersion)}.json`);
  }

  /** A path inside the records folder, as the records refer to each other. */
  relative(path: string): string {
    return relative(this.dir, path);
  }

  worldPath(runId: string, name: string): string {
    return join(this.dir, "world", safeName(runId), `${safeName(name)}.json`);
  }

  /** Keep one world answer of a run, for rebuilding the fake world from real shapes. */
  writeWorld(runId: string, name: string, data: unknown): string {
    const path = this.worldPath(runId, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
    return path;
  }

  webhooksPath(productId: string): string {
    return join(this.dir, "webhooks", `${safeName(productId)}.jsonl`);
  }

  appendWebhook(productId: string, line: WebhookLine): void {
    appendJsonLine(this.webhooksPath(productId), line);
  }

  /** What a run's build did: the repository, branch, issues, commits and the tools the builder was allowed. */
  buildPath(productId: string, runId: string): string {
    return join(this.runsDir, "builds", safeName(productId), `${safeName(runId)}.json`);
  }

  writeBuild(productId: string, runId: string, data: unknown): string {
    const path = this.buildPath(productId, runId);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
    return path;
  }

  /** A version's policies (oldest first), kept in the repository's records as the change's record (ADR 0003). */
  policiesPath(productId: string, version: string): string {
    return join(this.dir, "policies", safeName(productId), `${version}.json`);
  }

  /** The run's delivery file: a product belongs to one run (ADR 0007), so one file per product. */
  deliveriesPath(productId: string): string {
    return join(this.dir, "deliveries", `${safeName(productId)}.jsonl`);
  }

  appendDelivery(productId: string, line: DeliveryLine): void {
    appendJsonLine(this.deliveriesPath(productId), line);
  }

  relayItemsPath(): string {
    return join(this.runsDir, "relay", "items.jsonl");
  }

  /** One relay inbox item, already redacted, kept because the relay's item fields are not published. */
  appendRelayItem(line: { at: string; problem: string | null; item: unknown }): void {
    appendJsonLine(this.relayItemsPath(), line);
  }

  appendLedger(productId: string, line: LedgerInput): void {
    appendJsonLine(this.ledgerPath(productId), completeLedgerLine(line));
  }

  appendConversation(runId: string, orderId: string, line: ConversationLine): void {
    appendJsonLine(this.conversationPath(runId, orderId), line);
  }

  readConversation(runId: string, orderId: string): ConversationLine[] {
    return readJsonLines(this.conversationPath(runId, orderId)) as ConversationLine[];
  }

  /** The machine-read mold (`mold.json`) beside its readable `.md`. */
  writeMoldJson(productId: string, moldVersion: string, mold: unknown): string {
    const path = this.moldJsonPath(productId, moldVersion);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(mold, null, 2)}\n`);
    return path;
  }

  readMoldJson(productId: string, moldVersion: string): unknown {
    return JSON.parse(readFileSync(this.moldJsonPath(productId, moldVersion), "utf8")) as unknown;
  }

  writeMold(productId: string, moldVersion: string, markdown: string): string {
    const path = this.moldPath(productId, moldVersion);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, markdown);
    return path;
  }
}

/** One stage run, as the ledger records it. */
/** The folders the harness writes under the records root (the named ones are in the repository at its root). */
export const RECORD_FOLDERS = ["ledger", "conversations", "deliveries", "molds", "policies", "world", "webhooks", "runs"] as const;

/**
 * One stage run or one commit, as a line of `ledger/<product_id>.jsonl`. Every figure `RESULTS.md` adds up is on a line.
 * `commit` is the product repository's commit the line made (null for a stage that made none), `harness_commit` the
 * harness commit that ran it. Lines written before this shape was settled are migrated by `scripts/migrate-ledger.ts`;
 * their token split and route are null where the interim harness never recorded them.
 */
export interface LedgerLine {
  product_id: string;
  order_id: string;
  run_id: string | null;
  stage: string;
  harness: string;
  model: string;
  route: string | null;
  tokens: number;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_usd: number;
  /** What kind of cost `cost_usd` is: `billed`, `api_equivalent` or `free`; null for a stage that spent none. */
  cost_kind: string | null;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  outcome: "passed" | "failed";
  commit: string | null;
  harness_commit: string;
  issue: number | null;
  note: string;
}

/** What a stage hands `appendLedger`: the line without the fields it fills in. */
export type LedgerInput = Omit<LedgerLine, "run_id" | "route" | "tokens_in" | "tokens_out" | "cost_kind" | "commit" | "issue"> &
  Partial<Pick<LedgerLine, "run_id" | "route" | "tokens_in" | "tokens_out" | "cost_kind" | "commit" | "issue">>;

const LEDGER_ORDER: Array<keyof LedgerLine> = [
  "product_id", "order_id", "run_id", "stage", "harness", "model", "route", "tokens", "tokens_in", "tokens_out", "cost_usd", "cost_kind",
  "started_at", "finished_at", "duration_ms", "outcome", "commit", "harness_commit", "issue", "note",
];

/** A ledger line with every field present and in a fixed order (absent ones are null). */
export function completeLedgerLine(input: LedgerInput): LedgerLine {
  const full = { run_id: null, route: null, tokens_in: null, tokens_out: null, cost_kind: null, commit: null, issue: null, ...input } as Record<string, unknown>;
  return Object.fromEntries(LEDGER_ORDER.map((k) => [k, full[k] ?? null])) as unknown as LedgerLine;
}

/** One verified webhook the world sent to the app's `webhook_url`. */
export interface WebhookLine {
  received_at: string;
  product_id: string;
  webhook_id: string;
  type: string | null;
  /** The event's own id (`approval_id`, `refund_id`), when it has one. */
  event_id: string | null;
  data: unknown;
}

export interface DeliveryLine {
  at: string;
  request_id: string;
  kind: string;
  virtual_now: string;
  served_by_version: string | null;
  status: string;
  /** How it was answered: routed to the live version, from storage, or by waiting for the first attempt. */
  answered: "routed" | "stored" | "waited" | "failed";
}

export type ConversationLine =
  | {
      type: "question";
      at: string;
      order_id: string;
      question_id: string;
      persona_id: string;
      question: string;
      /** The question's number in the conversation (absent in the interim's scripted conversations). */
      number?: number;
      /** The topic it was asked for. */
      topic?: string;
      /** Which try at asking this was (a failed ask is retried once). */
      attempt?: number;
      /** The planner call that chose this question: route, tokens and cost. */
      model_call?: { route: string; tokens_in: number; tokens_out: number; cost_usd: number };
    }
  | { type: "answer"; at: string; order_id: string; question_id: string; persona_id: string; answer: string; number?: number; topic?: string }
  | { type: "error"; at: string; order_id: string; question_id: string; persona_id: string; error: string; number?: number; topic?: string };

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
/** What a build record is filed under: the run for a new product, the order for a change to it. */
export const buildKey = (order: { kind: string; runId: string; orderId: string }): string => (order.kind === "change" ? `change-${order.orderId}` : order.runId);

export function safeName(id: string): string {
  let name = "";
  for (const byte of Buffer.from(id, "utf8")) {
    const ch = String.fromCharCode(byte);
    name += /[A-Za-z0-9_-]/.test(ch) ? ch : `%${byte.toString(16).padStart(2, "0")}`;
  }
  return name;
}
