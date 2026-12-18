import { errorMessage } from "../errors.js";
import { DEFAULT_RETRY_DELAYS_MS, sleep as realSleep, withJitter } from "./retry.js";
import { RouteExhaustedError, type ChatRequest, type ChatResult, type ChatRoute, type CostKind } from "./types.js";

export interface ChatRouteOptions {
  name: string;
  account: string;
  /** OpenAI-compatible base URL, e.g. `https://openrouter.ai/api/v1`. */
  baseUrl: string;
  apiKey: string;
  model: string;
  costKind: Exclude<CostKind, "api_equivalent">;
  /** Used to work the cost out when the service reports none. */
  pricing?: { inPerMillion: number; outPerMillion: number };
  /** Added to every request body, e.g. OpenRouter's `{ usage: { include: true } }`. */
  extraBody?: Record<string, unknown>;
  timeoutMs?: number;
  retryDelaysMs?: readonly number[];
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
  fetch?: typeof fetch;
}

class TemporaryError extends Error {}

/**
 * A model over an OpenAI-compatible chat API (OpenRouter, NVIDIA). Temporary failures (429, 5xx,
 * timeouts, network) are retried with jittered waits; permanent ones are not; 402 (payment required)
 * means the account is spent and is reported as exhausted at once.
 */
export function chatRoute(options: ChatRouteOptions): ChatRoute {
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const doFetch = options.fetch ?? fetch;
  const delays = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? realSleep;

  async function once(request: ChatRequest): Promise<ChatResult> {
    const started = Date.now();
    let response: Response;
    try {
      response = await doFetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: options.model,
          messages: request.messages,
          temperature: request.temperature ?? 0,
          ...(request.maxTokens ? { max_tokens: request.maxTokens } : {}),
          ...options.extraBody,
        }),
        signal: AbortSignal.timeout(request.timeoutMs ?? options.timeoutMs ?? 60_000),
      });
    } catch (err) {
      throw new TemporaryError(`no answer from ${options.name}: ${errorMessage(err)}`);
    }
    if (response.status === 402) throw new RouteExhaustedError(`${options.name}: payment required (HTTP 402), the account is spent`);
    if (response.status === 429 || response.status >= 500) throw new TemporaryError(`${options.name} answered HTTP ${response.status}`);
    if (!response.ok) throw new Error(`${options.name} answered HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);

    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
    };
    const tokensIn = body.usage?.prompt_tokens ?? 0;
    const tokensOut = body.usage?.completion_tokens ?? 0;
    let costUsd = 0;
    if (options.costKind === "billed") {
      costUsd =
        typeof body.usage?.cost === "number"
          ? body.usage.cost
          : options.pricing
            ? (tokensIn * options.pricing.inPerMillion + tokensOut * options.pricing.outPerMillion) / 1_000_000
            : 0;
    }
    return {
      text: body.choices?.[0]?.message?.content ?? "",
      route: options.name,
      account: options.account,
      harness: "chat-api",
      model: options.model,
      tokensIn,
      tokensOut,
      costUsd,
      costKind: options.costKind,
      durationMs: Date.now() - started,
    };
  }

  return {
    name: options.name,
    account: options.account,
    model: options.model,
    async chat(request) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await once(request);
        } catch (err) {
          if (!(err instanceof TemporaryError) || attempt >= delays.length) {
            throw err instanceof TemporaryError ? new Error(err.message) : err;
          }
          await sleep(withJitter(delays[attempt]!, options.random));
        }
      }
    },
  };
}
