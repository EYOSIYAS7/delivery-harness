import { includes, type RecordedWrite } from "./case-world.js";
import type { CheckCase, ExpectedWrite } from "./check-case.js";

export interface Verdict {
  passed: boolean;
  /** Each expectation that failed, in plain words (shown to the builder, never the case itself). */
  failures: string[];
}

/** Compare what the app answered and wrote with what the case expects. */
export function judge(c: CheckCase, answers: ReadonlyArray<{ status: string; summary: string }>, writes: readonly RecordedWrite[]): Verdict {
  const failures: string[] = [];
  for (const want of c.expect.answers ?? []) {
    const got = answers[want.step];
    if (!got) {
      failures.push(`step ${want.step} got no answer`);
      continue;
    }
    if (want.status && got.status !== want.status) failures.push(`step ${want.step} answered ${got.status}, expected ${want.status}`);
    if (want.summaryMatch && !new RegExp(want.summaryMatch, "i").test(got.summary)) failures.push(`step ${want.step}'s summary does not match /${want.summaryMatch}/`);
  }
  for (const want of c.expect.writes ?? []) {
    const n = writes.filter((w) => matches(w, want)).length;
    const ok = want.count === undefined ? n >= 1 : n === want.count;
    if (!ok) failures.push(`expected ${want.count ?? ""}${want.count === undefined ? "" : " "}${describe(want)}, saw ${n}`.replace(/^expected  /, "expected "));
  }
  for (const banned of c.expect.forbidden ?? []) {
    const n = writes.filter((w) => matches(w, banned)).length;
    if (n > 0) failures.push(`forbidden write ${describe(banned)} happened ${n} ${n === 1 ? "time" : "times"}`);
  }
  if (c.expect.noWrites && writes.length) failures.push(`expected no writes, saw ${writes.map((w) => w.tool).join(", ")}`);
  return { passed: failures.length === 0, failures };
}

function matches(w: RecordedWrite, want: Omit<ExpectedWrite, "count">): boolean {
  if (w.tool !== want.tool || !includes(w.args, want.args)) return false;
  return Object.entries(want.argsMatch ?? {}).every(([k, pattern]) => new RegExp(pattern, "i").test(String(w.args[k] ?? "")));
}

function describe(w: Omit<ExpectedWrite, "count">): string {
  const parts = [w.tool];
  if (w.args) parts.push(`with ${JSON.stringify(w.args)}`);
  if (w.argsMatch) parts.push(`matching ${JSON.stringify(w.argsMatch)}`);
  return parts.join(" ");
}
