import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { errorMessage } from "../errors.js";
import type { ExampleResult } from "../reference-desk/decision-examples.js";
import { safeName } from "../records.js";

/** How long a desk may take to print that it is listening, and to run its decision tests. */
const READY_TIMEOUT_MS = 15_000;
const CHECK_TIMEOUT_MS = 60_000;
const HEALTH_TIMEOUT_MS = 3_000;

export interface DeskProcessesOptions {
  /** The command that runs the reference desk program, before its `check` / `serve` arguments. */
  command: readonly string[];
  /** Where each product's store lives: `<productsDir>/<product_id>.db` (ADR 0002). */
  productsDir: string;
  log: (line: string) => void;
  /** The harness's desk services, handed to each `serve` process in its environment (never on its command line). */
  services?: () => { url: string; token: string } | undefined;
  /** A version's policies file, when it has one (a version without runs policy v1). */
  policiesFile?: (productId: string, version: string) => string | undefined;
  /**
   * How to run a version that is a built product: its checkout (the process starts there with `src/main.ts`) and,
   * when set, the `bwrap` arguments that wrap it. A version this does not know runs the reference desk.
   */
  built?: (productId: string, version: string) => { dir: string; sandbox?: (dir: string, store: string) => string[] } | undefined;
}


interface RunningDesk {
  child: ChildProcess;
  url: string;
  exited: Promise<void>;
}

/**
 * The desks' processes: one child process per version, each on its own localhost port, all versions of a product
 * sharing that product's store (ADRs 0001, 0002). A version is either the reference desk or a built product's checkout.
 */
export class DeskProcesses {
  readonly #options: DeskProcessesOptions;
  readonly #running = new Map<string, RunningDesk>();

  constructor(options: DeskProcessesOptions) {
    this.#options = options;
  }

  productStorePath(productId: string): string {
    return join(this.#options.productsDir, `${safeName(productId)}.db`);
  }

  /** Run the desk's decision tests in a process of their own. */
  async check(): Promise<ExampleResult[]> {
    const child = this.#spawn(["check"], "ignore");
    let stdout = "";
    let stderr = "";
    child.stdout!.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr!.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`the decision tests did not finish within ${CHECK_TIMEOUT_MS / 1000} s`));
      }, CHECK_TIMEOUT_MS);
      child.on("error", (err) => (clearTimeout(timer), reject(err)));
      child.on("close", (exitCode) => (clearTimeout(timer), resolve(exitCode)));
    });
    const line = stdout.split("\n").find((l) => l.startsWith("{"));
    const parsed = line ? (JSON.parse(line) as { results?: ExampleResult[] }) : undefined;
    if (!parsed?.results) throw new Error(`the decision tests gave no results (exit ${code}): ${lastLine(stderr)}`);
    return parsed.results;
  }

  /** Start a version's process (stopping one already running for it) and answer its local URL. */
  async start(productId: string, version: string): Promise<string> {
    await this.stop(productId, version);
    // stdin stays open: the desk exits when it closes, so a crashed harness leaves none behind.
    const built = this.#options.built?.(productId, version);
    const policies = built ? undefined : this.#options.policiesFile?.(productId, version);
    const serve = ["serve", "--product", productId, "--version", version, "--store", this.productStorePath(productId), ...(policies ? ["--policies", policies] : [])];
    const child = built ? this.#spawnBuilt(built, serve) : this.#spawn(serve, "pipe");
    const key = keyOf(productId, version);
    let stderr = "";
    child.stderr!.on("data", (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-2000)));
    const exited = new Promise<void>((resolve) => child.on("close", () => resolve()));
    exited.then(() => {
      if (this.#running.get(key)?.child === child) {
        this.#running.delete(key);
        this.#options.log(`desk ${productId} ${version}: process ended`);
      }
    });

    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`it did not start listening within ${READY_TIMEOUT_MS / 1000} s`)), READY_TIMEOUT_MS);
      const lines = createInterface({ input: child.stdout! });
      lines.on("line", (line) => {
        try {
          const ready = JSON.parse(line) as { ready?: boolean; port?: number };
          if (ready.ready && typeof ready.port === "number") {
            clearTimeout(timer);
            resolve(ready.port);
          }
        } catch {
          // Not the ready line.
        }
      });
      child.on("error", (err) => (clearTimeout(timer), reject(err)));
      exited.then(() => (clearTimeout(timer), reject(new Error(`it exited before listening: ${lastLine(stderr)}`))));
    }).catch(async (err: unknown) => {
      child.kill("SIGKILL");
      await exited;
      throw new Error(`${built ? "the built product" : "the reference desk"} ${version} did not start: ${errorMessage(err)}`);
    });

    const url = `http://127.0.0.1:${port}`;
    this.#running.set(key, { child, url, exited });
    this.#options.log(`desk ${productId} ${version}: listening at ${url}`);
    return url;
  }

  /** The local URL of a running version, if it is running. */
  url(productId: string, version: string): string | undefined {
    return this.#running.get(keyOf(productId, version))?.url;
  }

  /** Ask a running version's health endpoint; answers why it is unhealthy, or null when healthy. */
  async health(productId: string, version: string): Promise<string | null> {
    const url = this.url(productId, version);
    if (!url) return "the version is not running";
    try {
      const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
      const body = (await response.json().catch(() => ({}))) as { status?: unknown; product_id?: unknown; version?: unknown };
      if (response.status !== 200 || body.status !== "ok") return `the health endpoint answered ${response.status} ${JSON.stringify(body)}`;
      if (body.product_id !== productId || body.version !== version) {
        return `the health endpoint names ${String(body.product_id)} ${String(body.version)}, not ${productId} ${version}`;
      }
      return null;
    } catch (err) {
      return `the health endpoint did not answer: ${errorMessage(err)}`;
    }
  }

  async stop(productId: string, version: string): Promise<void> {
    const key = keyOf(productId, version);
    const desk = this.#running.get(key);
    if (!desk) return;
    this.#running.delete(key);
    desk.child.stdin?.end();
    desk.child.kill("SIGTERM");
    const killed = setTimeout(() => desk.child.kill("SIGKILL"), 5000);
    await desk.exited;
    clearTimeout(killed);
    this.#options.log(`desk ${productId} ${version}: stopped`);
  }

  #spawn(args: string[], stdin: "ignore" | "pipe"): ChildProcess {
    const [cmd, ...prefix] = this.#options.command;
    if (!cmd) throw new Error("no command to run the reference desk");
    const services = this.#options.services?.();
    const env: NodeJS.ProcessEnv = { ...process.env, ...(services ? { DESK_SERVICES_URL: services.url, DESK_SERVICES_TOKEN: services.token } : {}) };
    // The desk reaches the world only through the harness: it gets no world token and no reader key.
    delete env.NVIDIA_API_KEY;
    return spawn(cmd, [...prefix, ...args], { stdio: [stdin, "pipe", "pipe"], env });
  }

  /** A built product: `node src/main.ts serve …` in its checkout, with only what a desk needs in its environment. */
  #spawnBuilt(built: { dir: string; sandbox?: (dir: string, store: string) => string[] }, serve: string[]): ChildProcess {
    const services = this.#options.services?.();
    const env: Record<string, string> = {};
    for (const key of ["PATH", "HOME", "LANG", "LC_ALL", "TMPDIR"]) if (process.env[key] !== undefined) env[key] = process.env[key]!;
    if (services) {
      env.DESK_SERVICES_URL = services.url;
      env.DESK_SERVICES_TOKEN = services.token;
    }
    const command = [process.execPath, "--disable-warning=ExperimentalWarning", "src/main.ts", ...serve];
    const store = serve[serve.indexOf("--store") + 1]!;
    const argv = built.sandbox ? ["bwrap", ...built.sandbox(built.dir, store), "--", ...command] : command;
    return spawn(argv[0]!, argv.slice(1), { cwd: built.dir, stdio: ["pipe", "pipe", "pipe"], env });
  }

  async stopAll(): Promise<void> {
    await Promise.all(
      [...this.#running.keys()].map((key) => {
        const [productId, version] = JSON.parse(key) as [string, string];
        return this.stop(productId, version);
      }),
    );
  }
}

const keyOf = (productId: string, version: string) => JSON.stringify([productId, version]);

function lastLine(text: string): string {
  return text.trim().split("\n").at(-1) ?? "no output";
}
