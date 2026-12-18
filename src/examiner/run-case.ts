import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorMessage } from "../errors.js";
import type { WorldTool } from "../world/world-client.js";
import { CaseWorld } from "./case-world.js";
import type { CheckServices } from "./check-services.js";
import type { CheckCase } from "./check-case.js";
import { judge, type Verdict } from "./judge.js";

export interface CaseRun extends Verdict {
  answers: Array<{ status: string; summary: string }>;
  durationMs: number;
}

export interface RunCaseOptions {
  /** The built app's folder (`src/main.ts`, `runtime/`): started as its own process. */
  appDir: string;
  tools: readonly WorldTool[];
  services: CheckServices;
  /** The services' address, as `CheckServices.start()` gave it. */
  address: { url: string; token: string };
  /** `bwrap` arguments that wrap the app (network kept: it reaches the check services on localhost). */
  sandbox?: (cwd: string) => string[];
  /** The command that starts the app, before `serve …` (default: the product's own `src/main.ts`). The oracle passes the reference desk's. */
  command?: readonly string[];
  stepTimeoutMs?: number;
  readyTimeoutMs?: number;
}

let counter = 0;

/**
 * One check case against the built app, as a black box: its own process, a store of its own, a world that
 * answers only from the case. Each step is sent as Sim Hours would send it; `repeat` sends an earlier step
 * again with the same request id. The judge compares answers and recorded writes with the case.
 */
export async function runCase(c: CheckCase, options: RunCaseOptions): Promise<CaseRun> {
  const started = Date.now();
  const productId = `check-${process.pid}-${++counter}`;
  const world = new CaseWorld(options.tools, c.fixtures);
  options.services.use(productId, world);
  const store = mkdtempSync(join(tmpdir(), "check-store-"));
  const command = [...(options.command ?? ["node", "--disable-warning=ExperimentalWarning", "src/main.ts"]), "serve", "--product", productId, "--version", "check", "--store", join(store, "app.db")];
  const argv = options.sandbox ? ["bwrap", ...options.sandbox(options.appDir), "--", ...command] : command;
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", DESK_SERVICES_URL: options.address.url, DESK_SERVICES_TOKEN: options.address.token };
  const child = spawn(argv[0]!, argv.slice(1), { cwd: options.appDir, env, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-2000)));
  try {
    const port = await ready(child, options.readyTimeoutMs ?? 15_000, () => stderr);
    const base = `http://127.0.0.1:${port}`;
    const answers: Array<{ status: string; summary: string }> = [];
    const sent: Array<{ path: string; body: unknown }> = [];
    for (const [i, step] of c.steps.entries()) {
      let request: { path: string; body: unknown };
      if (step.deliver) {
        request = { path: "/deliver", body: { product_id: productId, request_id: step.deliver.request_id ?? `chk-${i}`, kind: step.deliver.kind, virtual_now: step.deliver.virtual_now, payload: step.deliver.payload } };
      } else if (step.event) {
        request = { path: "/event", body: { type: step.event.type, data: step.event.data, webhook_id: `evt-${i}` } };
      } else {
        const again = sent[step.repeat!];
        if (!again) throw new Error(`step ${i} repeats step ${step.repeat}, which does not exist`);
        request = again;
      }
      sent.push(request);
      answers.push(await post(base + request.path, request.body, options.stepTimeoutMs ?? 40_000));
    }
    return { ...judge(c, answers, world.writes), answers, durationMs: Date.now() - started };
  } catch (err) {
    return { passed: false, failures: [`the app could not be run: ${errorMessage(err)}`], answers: [], durationMs: Date.now() - started };
  } finally {
    options.services.forget(productId);
    child.stdin.end();
    child.kill("SIGKILL");
    rmSync(store, { recursive: true, force: true });
  }
}

function ready(child: ReturnType<typeof spawn>, timeoutMs: number, stderr: () => string): Promise<number> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(new Error(`the app did not start within ${timeoutMs / 1000} s${stderr() ? `: ${stderr().trim().split("\n").pop()}` : ""}`)), timeoutMs);
    child.stdout!.on("data", (chunk: Buffer) => {
      buffer += chunk.toString();
      for (const line of buffer.split("\n")) {
        try {
          const parsed = JSON.parse(line) as { ready?: boolean; port?: number };
          if (parsed.ready && typeof parsed.port === "number") {
            clearTimeout(timer);
            resolve(parsed.port);
            return;
          }
        } catch {
          // not the ready line
        }
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`the app exited (${code}) before it was ready${stderr() ? `: ${stderr().trim().split("\n").pop()}` : ""}`));
    });
  });
}

async function post(url: string, body: unknown, timeoutMs: number): Promise<{ status: string; summary: string }> {
  const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  const answer = (await response.json()) as { status?: string; summary?: string; error?: string };
  if (!response.ok || answer.error) throw new Error(`${url.split("/").pop()} answered ${response.status}: ${answer.error ?? "no answer"}`);
  return { status: String(answer.status), summary: String(answer.summary ?? "") };
}

/** A copy of a built app without its git history, for a gate run (the original is never run against checks). */
export function copyApp(from: string, to: string): string {
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true, filter: (src) => !/(^|\/)\.git(\/|$)/.test(src) });
  return to;
}
