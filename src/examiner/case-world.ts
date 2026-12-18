import type { WorldTool } from "../world/world-client.js";
import type { Fixture } from "./check-case.js";

export interface RecordedWrite {
  tool: string;
  args: Record<string, unknown>;
}

/**
 * The world as one check case describes it. Reads answer from the first fixture whose `match` the call's
 * arguments include; with none they answer `not_found`. A tool whose schema takes an `idempotency_key` is
 * a write: it is recorded once per key and a repeat answers the first result, as the real world does.
 * Arguments are checked against the tool's schema first, so a malformed call fails like the real one.
 */
export class CaseWorld {
  readonly tools: readonly WorldTool[];
  readonly writes: RecordedWrite[] = [];
  readonly #fixtures: Map<string, Array<Fixture & { left: number }>>;
  readonly #byKey = new Map<string, unknown>();
  #counter = 0;

  constructor(tools: readonly WorldTool[], fixtures: Record<string, Fixture[]>) {
    this.tools = tools;
    this.#fixtures = new Map(Object.entries(fixtures).map(([t, list]) => [t, list.map((f) => ({ ...f, left: f.times ?? Infinity }))]));
  }

  async call(tool: string, args: Record<string, unknown>): Promise<unknown> {
    const found = this.tools.find((t) => t.name === tool);
    if (!found) throw new Error(`the world offers no such tool ${tool}`);
    const missing = (found.inputSchema.required ?? []).filter((r) => args[r] === undefined || args[r] === null);
    if (missing.length) throw new Error(`${tool}: invalid_arguments (missing ${missing.join(", ")})`);
    const isWrite = Object.keys(found.inputSchema.properties ?? {}).includes("idempotency_key");
    const key = isWrite && args.idempotency_key !== undefined ? `${tool}:${String(args.idempotency_key)}` : undefined;
    if (key && this.#byKey.has(key)) return this.#byKey.get(key);

    const fixture = this.#fixtures.get(tool)?.find((f) => f.left > 0 && includes(args, f.match));
    if (fixture) {
      fixture.left -= 1;
      if (fixture.error !== undefined && fixture.lost && isWrite) {
        // The write happened; only its answer was lost. A retry under the same key must change nothing.
        const done = defaultWriteResult(tool, ++this.#counter);
        this.writes.push({ tool, args });
        if (key) this.#byKey.set(key, done);
        throw new Error(`${tool}: ${fixture.error}`);
      }
      if (fixture.error !== undefined) throw new Error(`${tool}: ${fixture.error}`);
    }
    if (!isWrite) {
      if (!fixture) throw new Error(`${tool}: not_found (no record matches ${JSON.stringify(args)})`);
      return fixture.result;
    }
    const result = fixture?.result ?? defaultWriteResult(tool, ++this.#counter);
    this.writes.push({ tool, args });
    if (key) this.#byKey.set(key, result);
    return result;
  }
}

/** Does `args` include every key of `want`, equal as strings (so 1250 matches "1250")? */
export function includes(args: Record<string, unknown>, want: Record<string, unknown> | undefined): boolean {
  if (!want) return true;
  return Object.entries(want).every(([k, v]) => k in args && same(args[k], v));
}

function same(a: unknown, b: unknown): boolean {
  if (typeof b === "object" && b !== null) return JSON.stringify(a) === JSON.stringify(b);
  return String(a) === String(b);
}

function defaultWriteResult(tool: string, n: number): Record<string, unknown> {
  if (/approval/.test(tool)) return { approval_id: `AP-${n}`, status: "pending" };
  if (/refund/.test(tool)) return { refund_id: `RF-${n}`, status: "pending" };
  if (/credit/.test(tool)) return { credit_id: `CR-${n}`, status: "issued" };
  return { ok: true, id: `${tool}-${n}` };
}
