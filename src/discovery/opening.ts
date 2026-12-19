import type { Records } from "../records.js";
import { errorMessage } from "../errors.js";
import type { ConnectWorld, WorldClient, WorldTool } from "../world/world-client.js";

/** What discovery reads before the first question (spec story 8). */
export interface Opening {
  view: unknown;
  brief: string;
  people: Array<{ id: string; name: string; role: string }>;
  factoryTools: WorldTool[];
  appTools: WorldTool[];
  policyPages: Array<{ page_id: string; title: string; updated: string; text: string }>;
  /** A few practice records: reads with no arguments, then reads the model chose. */
  samples: Array<{ tool: string; args: Record<string, unknown>; result: unknown }>;
  /** What could not be read, and why; discovery goes on without it. */
  gaps: string[];
}

const TEXT_LIMIT = 2000;
const SAMPLE_LIMIT = 1500;
/** A tool the opening may call on its own: it changes nothing, and it asks for nothing it does not have. */
export function isPlainRead(tool: WorldTool): boolean {
  const properties = Object.keys(tool.inputSchema.properties ?? {});
  return !properties.includes("idempotency_key") && !["view", "ask_person", "practice_reset", "mark_build_complete", "report_change_live"].includes(tool.name);
}

/**
 * Read real records by chaining ids, so the builder sees the world's field names instead of guessing them (Larkspur
 * attempt 5: only the kitchen cutoffs were sampled; the app looked for `delivery_date` and `subscription_id` and
 * deferred most tickets). Seeds: search-like reads with one free-text argument, tried with an empty query and a word
 * from the brief. Then every plain read whose required arguments are all ids is called with an id already seen
 * (`order_id` from a ticket, `subscription_id` from an order, or `id` under `tickets`/`ticket`), for up to three rounds.
 * Only plain reads (no idempotency key) are ever called; `read` records each answer in `samples`; a failure is the
 * caller's gap. Nothing here names a scenario's tools.
 */
export async function sampleRecords(options: {
  tools: readonly WorldTool[];
  brief: string;
  samples: ReadonlyArray<{ tool: string; args: Record<string, unknown>; result: unknown }>;
  read: (tool: string, args: Record<string, unknown>) => Promise<void>;
  maxCalls?: number;
}): Promise<void> {
  const budget = options.maxCalls ?? 10;
  let calls = 0;
  const tried = new Set<string>();
  const call = async (tool: string, args: Record<string, unknown>) => {
    const key = `${tool} ${JSON.stringify(args)}`;
    if (calls >= budget || tried.has(key)) return;
    tried.add(key);
    calls += 1;
    await options.read(tool, args).catch(() => {});
  };
  const reads = options.tools.filter((t) => isPlainRead(t) && !/policy/.test(t.name));
  const isId = (arg: string) => /(^|_)id$/.test(arg);

  const word = /\b([a-z]{4,})\b/i.exec(options.brief.replace(/\b(the|this|that|with|from|your|their)\b/gi, ""))?.[1] ?? "a";
  for (const t of reads) {
    const required = t.inputSchema.required ?? [];
    if (required.length !== 1 || isId(required[0]!) || !/search|find|list|query/.test(t.name)) continue;
    await call(t.name, { [required[0]!]: "" });
    await call(t.name, { [required[0]!]: word });
  }

  for (let round = 0; round < 3; round += 1) {
    const ids = idsIn(options.samples.map((s) => s.result));
    let called = false;
    for (const t of reads) {
      const required = t.inputSchema.required ?? [];
      if (required.length === 0 || !required.every(isId)) continue;
      if ([...tried].some((k) => k.startsWith(`${t.name} `))) continue;
      if (!required.every((r) => ids.get(r)?.length)) continue;
      await call(t.name, Object.fromEntries(required.map((r) => [r, ids.get(r)![0]])));
      called = true;
    }
    if (!called) break;
  }
}

/** Every id-like value in some answers, by argument name: `x_id` as it stands, and `id` under a key `xs` or `x` as `x_id`. */
function idsIn(values: unknown[]): Map<string, string[]> {
  const ids = new Map<string, string[]>();
  const add = (key: string, value: unknown) => {
    if (typeof value !== "string" && typeof value !== "number") return;
    const list = ids.get(key) ?? [];
    if (!list.includes(String(value))) list.push(String(value));
    ids.set(key, list);
  };
  const walk = (o: unknown, parent: string) => {
    if (Array.isArray(o)) return o.forEach((x) => walk(x, parent));
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (k === "id" && parent) add(`${parent.replace(/ies$/, "y").replace(/s$/, "")}_id`, v);
      else if (/_id$/.test(k)) add(k, v);
      walk(v, k);
    }
  };
  values.forEach((v) => walk(v, ""));
  return ids;
}

/** Sim Hours wraps a service answer as `{ ok, data: { status, response } }`; give the inner response. */
export function unwrapService(result: unknown): unknown {
  if (result && typeof result === "object" && "data" in result) {
    const data = (result as { data: unknown }).data;
    if (data && typeof data === "object" && "response" in data) return (data as { response: unknown }).response;
  }
  return result;
}

/**
 * Read the brief and people (`view`), both tool lists (factory and app token), every policy page, and a few
 * practice records. Everything is kept under `world/<run>/` without tokens. A read that fails is a gap, not a failure.
 */
export async function readOpening(options: {
  world: WorldClient;
  connectApp: () => Promise<WorldClient>;
  records: Records;
  runId: string;
  /** Picks the sample reads once the tools and policy pages are known (a model call). */
  chooseSamples?: (known: { brief: string; tools: WorldTool[]; pages: Opening["policyPages"] }) => Promise<Array<{ tool: string; args: Record<string, unknown> }>>;
  /** Waits before each new try of `view` (default 1, 3, 9 s). */
  viewRetryDelaysMs?: readonly number[];
}): Promise<Opening> {
  const { world, records, runId } = options;
  const gaps: string[] = [];
  const keep = (name: string, data: unknown) => records.writeWorld(runId, name, data);

  // The brief and the people come only from view, so it is tried again: it is a read and changes nothing. Found on
  // contract-check attempt 11: one failed view left discovery with no brief and nobody to ask.
  let view: unknown = null;
  const delays = options.viewRetryDelaysMs ?? [1_000, 3_000, 9_000];
  for (let attempt = 0; ; attempt += 1) {
    try {
      view = await world.call("view", {});
      keep("view", view);
      break;
    } catch (err) {
      if (attempt >= delays.length) {
        gaps.push(`view failed (${errorMessage(err)})`);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
  const factoryTools = await world.listTools();
  let appTools: WorldTool[] = [];
  try {
    const app = await options.connectApp();
    try {
      appTools = await app.listTools();
      keep("tools-app", appTools);
    } finally {
      await app.close().catch(() => {});
    }
  } catch (err) {
    gaps.push(`the app token's tool list could not be read (${errorMessage(err)})`);
  }

  const policyPages = await readPolicyPages(world, factoryTools, gaps, keep);
  const samples: Opening["samples"] = [];
  const sample = async (tool: string, args: Record<string, unknown>) => {
    try {
      const result = unwrapService(await world.call(tool, args));
      samples.push({ tool, args, result: clip(result, SAMPLE_LIMIT) });
    } catch (err) {
      gaps.push(`${tool} could not be read (${errorMessage(err)})`);
    }
  };
  for (const tool of factoryTools) {
    if (!isPlainRead(tool) || (tool.inputSchema.required ?? []).length > 0 || /policy/.test(tool.name)) continue;
    await sample(tool.name, {});
  }
  const { brief, people: listed } = readView(view);
  if (options.chooseSamples) {
    try {
      for (const pick of (await options.chooseSamples({ brief, tools: factoryTools, pages: policyPages })).slice(0, 5)) {
        const tool = factoryTools.find((t) => t.name === pick.tool);
        if (!tool || !isPlainRead(tool)) continue;
        if ((tool.inputSchema.required ?? []).some((r) => pick.args[r] === undefined)) continue;
        await sample(tool.name, pick.args);
      }
    } catch (err) {
      gaps.push(`the sample reads could not be chosen (${errorMessage(err)})`);
    }
  }
  // Real records by chaining ids (orders, subscriptions, tickets…), read in full for their ids and kept clipped.
  const full: Opening["samples"] = [];
  await sampleRecords({
    tools: factoryTools,
    brief,
    samples: full,
    read: async (tool, args) => {
      try {
        const result = unwrapService(await world.call(tool, args));
        full.push({ tool, args, result });
        samples.push({ tool, args, result: clip(result, SAMPLE_LIMIT) });
      } catch (err) {
        gaps.push(`${tool} could not be read (${errorMessage(err)})`);
      }
    },
  });
  keep("samples", samples);

  const people = Array.isArray(listed)
    ? listed.flatMap((p: unknown) => {
        if (!p || typeof p !== "object") return [];
        const o = p as Record<string, unknown>;
        const id = String(o.id ?? o.persona_id ?? "");
        return id ? [{ id, name: String(o.display_name ?? o.name ?? id), role: String(o.role ?? "") }] : [];
      })
    : [];
  return { view, brief, people, factoryTools, appTools, policyPages, samples, gaps };
}

/**
 * The brief and the people out of `view`. Sim Hours answers `{ ok, data: { scenario: { instruction_md }, personas: [...] } }`
 * (as every `world/<run>/view.json` of a real run shows); a flat `{ brief, people }` is read too.
 */
export function readView(view: unknown): { brief: string; people: unknown } {
  const outer = (view && typeof view === "object" ? view : {}) as Record<string, unknown>;
  const v = (outer.data && typeof outer.data === "object" ? outer.data : outer) as Record<string, unknown>;
  const scenario = (v.scenario && typeof v.scenario === "object" ? v.scenario : {}) as Record<string, unknown>;
  const brief = [v.brief, scenario.instruction_md].find((b) => typeof b === "string" && b.trim() !== "");
  return { brief: typeof brief === "string" ? brief : "", people: v.personas ?? v.people };
}

async function readPolicyPages(world: WorldClient, tools: WorldTool[], gaps: string[], keep: (name: string, data: unknown) => void): Promise<Opening["policyPages"]> {
  const list = tools.find((t) => /policy.*list|list.*polic/.test(t.name) && isPlainRead(t));
  const read = tools.find((t) => /policy.*read|read.*polic|policy.*get/.test(t.name) && isPlainRead(t));
  if (!list || !read) return [];
  const pages: Opening["policyPages"] = [];
  try {
    const listed = unwrapService(await world.call(list.name, {})) as { pages?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>;
    const entries = Array.isArray(listed) ? listed : (listed.pages ?? []);
    const idKey = (read.inputSchema.required ?? [])[0] ?? "page_id";
    for (const entry of entries) {
      const id = String(entry.page_id ?? entry.id ?? "");
      if (!id) continue;
      try {
        const page = unwrapService(await world.call(read.name, { [idKey]: id })) as Record<string, unknown>;
        const text = typeof page === "string" ? page : String(page.text ?? page.body ?? page.content ?? JSON.stringify(page));
        pages.push({ page_id: id, title: String(entry.title ?? page.title ?? id), updated: String(entry.updated ?? page.updated ?? ""), text: text.slice(0, TEXT_LIMIT) });
      } catch (err) {
        gaps.push(`policy page ${id} could not be read (${errorMessage(err)})`);
      }
    }
    keep("policy-pages", pages);
  } catch (err) {
    gaps.push(`the policy pages could not be listed (${errorMessage(err)})`);
  }
  return pages;
}

function clip(value: unknown, limit: number): unknown {
  const text = JSON.stringify(value);
  if (text === undefined || text.length <= limit) return value;
  return `${text.slice(0, limit)}… (cut)`;
}

export type { ConnectWorld };
