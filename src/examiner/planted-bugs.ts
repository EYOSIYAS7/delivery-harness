import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Bugs planted by code, no model (spec story 36): each is a small edit to a copy of the built app, so the checks can
 * be shown to catch it. Some are in the harness's runtime copy (a repeat acted on twice, an amount off by one, an
 * approval never asked for), some in the builder's rules (a comparison flipped).
 */
export interface PlantedBug {
  id: string;
  describe: string;
  /** Edits the copy at `dir`; false when the edit does not apply (the bug is left out). */
  apply(dir: string): boolean;
}

const edit = (dir: string, file: string, from: string | RegExp, to: string | ((m: string) => string)): boolean => {
  const path = join(dir, file);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return false;
  }
  const next = typeof from === "string" ? (text.includes(from) ? text.replace(from, to as string) : text) : text.replace(from, to as never);
  if (next === text) return false;
  writeFileSync(path, next);
  return true;
};

const RUNTIME_BUGS: PlantedBug[] = [
  {
    id: "key-not-stable",
    describe: "a retried write carries a new idempotency key each time, so a write whose answer was lost is done again",
    apply: (dir) =>
      edit(
        dir,
        "runtime/world.ts",
        "return unwrap(tool, await this.#services.call(tool, args));",
        'return unwrap(tool, await this.#services.call(tool, typeof args.idempotency_key === "string" ? { ...args, idempotency_key: `${args.idempotency_key}#${attempt}` } : args));',
      ),
  },
  {
    id: "amount-off-by-one",
    describe: "every amount written is one minor unit too high",
    apply: (dir) =>
      edit(dir, "runtime/desk.ts", "{ ...args, idempotency_key: key(part) } : args)", "{ ...args, ...(typeof args.amount === \"number\" ? { amount: args.amount + 1 } : {}), idempotency_key: key(part) } : args)"),
  },
  {
    id: "approval-never-asked",
    describe: "an approval is recorded here but never requested from the team",
    apply: (dir) =>
      edit(
        dir,
        "runtime/desk.ts",
        'if (!tool) throw new Error("the world offers no tool to request an approval");',
        'if (tool) { store.addApproval({ approvalId: `${subject}:approval`, subject, worldSubject: request.subject, amountCents: request.amountCents, data: request.data }); return `${subject}:approval`; }',
      ),
  },
  {
    id: "approval-settled-twice",
    describe: "an approval that was already decided is acted on again, under a new key, when its decision arrives twice",
    apply: (dir) =>
      edit(dir, "runtime/desk.ts", 'if (found.status !== "pending" && found.result)', 'if (false && found.status !== "pending" && found.result)') &&
      edit(dir, "runtime/desk.ts", 'if (again && again.status !== "pending" && again.result) return again.result;', "") &&
      edit(dir, "runtime/desk.ts", "const ctx = await this.#context(approval.subject, new Date().toISOString(),", "const ctx = await this.#context(`${approval.subject}#${Math.random()}`, new Date().toISOString(),"),
  },
  {
    id: "event-handled-twice",
    describe: "an event that was already handled is handled again, under a new key, when it arrives twice",
    apply: (dir) =>
      edit(dir, "runtime/desk.ts", "const seen = this.#o.store.event(key);", "const seen = undefined;") &&
      edit(dir, "runtime/desk.ts", "const again = this.#o.store.event(key);\n      if (again) return again;", "") &&
      edit(dir, "runtime/desk.ts", "const ctx = await this.#context(`event:${key}`,", "const ctx = await this.#context(`event:${key}#${Math.random()}`,"),
  },
  {
    id: "no-retry",
    describe: "a temporary failure is not retried",
    apply: (dir) => edit(dir, "runtime/world.ts", "delaysMs: [1_000, 2_000, 4_000]", "delaysMs: []"),
  },
];

/** A comparison in the builder's rules, `a > b`, flipped to `a >= b` (and the like): an off-by-one at a limit. */
export function comparisonBugs(productSource: string, limit = 4): PlantedBug[] {
  const sites = [...productSource.matchAll(/(?<=[\w)\]])\s(>=|<=|>|<)\s(?=[\w(\-"'])/g)].map((m) => ({ index: m.index!, op: m[1]!, text: m[0] }));
  const chosen = sites.length <= limit ? sites : Array.from({ length: limit }, (_, i) => sites[Math.floor((i * sites.length) / limit)]!);
  const flip: Record<string, string> = { ">": ">=", ">=": ">", "<": "<=", "<=": "<" };
  return chosen.map((site, n) => ({
    id: `comparison-${n + 1}`,
    describe: `the comparison \`${site.op}\` at offset ${site.index} of src/product.ts is flipped to \`${flip[site.op]}\``,
    apply: (dir) => {
      const path = join(dir, "src/product.ts");
      const text = readFileSync(path, "utf8");
      if (text.slice(site.index, site.index + site.text.length) !== site.text) return false;
      writeFileSync(path, text.slice(0, site.index) + site.text.replace(site.op, flip[site.op]!) + text.slice(site.index + site.text.length));
      return true;
    },
  }));
}

export function plantedBugs(productSource: string): PlantedBug[] {
  return [...RUNTIME_BUGS, ...comparisonBugs(productSource)];
}
