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
