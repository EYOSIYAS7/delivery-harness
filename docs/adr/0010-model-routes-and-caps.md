# Model calls run on named routes, capped per account, falling back along each stage's chain

Every model call goes through one router (`src/models/`): a stage (discovery, examiner, reader, implement, change_edit) names a chain of routes, each a model behind an account. The router skips an account at its cap, hands a failing route's call to the next, retires an account whose key is spent (402) or whose usage limit is reached, and books every answer's tokens and cost with its **cost kind**: `billed` (OpenRouter), `api_equivalent` (Claude Code on the developer's subscription, which reports what the same use would cost on the API though nothing is charged), or `free` (NVIDIA). That is what lets every ledger figure say what it is.

Three accounts, each where it is strongest (issue 02, spec "Model routing"):

- **Claude Pro subscription**, through Claude Code headless, for writing the product (`implement`), Sonnet 5.5. The team allowed using a personal subscription (told to the developer on 2026-12-18), although the brief says "no personal credentials inside it"; `CLAIMS.md` discloses it. The developer set a ceiling of **25% of the weekly limit** for the harness. Anthropic publishes the limit only as a percentage in `/usage`, so the cap (`SUBSCRIPTION_CAP_USD`, in API-equivalent dollars) is calibrated by measuring one build's `/usage` change against its reported dollars; until then it is a conservative $3.
- **OpenRouter** (the course's key, $3 limit; cap `OPENROUTER_CAP_USD`, default $2.75) for short calls where judgement matters (discovery, examiner: Sonnet 5.5 at $2/$10 per million tokens) and for Claude Code fallbacks on Haiku 5.5 ($0.10/$0.50). Prices: `docs/evidence/openrouter-prices-2026-12-18.json`, fetched from OpenRouter's public model list. Claude Code reaches it with `ANTHROPIC_BASE_URL=https://openrouter.ai/api`; OpenRouter warns that Claude Code may misbehave with non-Anthropic models, so only Claude models are routed there.
- **NVIDIA** free tier (about 40 requests a minute) for per-delivery ticket reading, proven in the interim (run `01a27fd9`, 40 of 41 right), and as the last fallback for discovery and the examiner.

## Considered Options

- Claude Code on the OpenRouter key only: within the rules as written, but $3 buys about two Sonnet builds; Haiku would have to write the product.
- Our own coding loop on NVIDIA: free, but the rate limit stalls an agent loop and we would write file editing and test running ourselves.
- A single provider for everything: simpler, but no fallback when one account runs out mid-run.

## Consequences

- `--bare` never reads the OAuth login, so subscription sessions run without it and are kept lean with `--strict-mcp-config`, `--disable-slash-commands`, `--setting-sources project` and `--no-session-persistence`; measured fixed context is about 14k tokens per session (smoke test, 2026-12-18).
- A builder session gets only `PATH`, `HOME`, `USER`, `LANG`, `LC_ALL`, `TMPDIR`, `SHELL`, `TERM`, `XDG_CONFIG_HOME` (and, on OpenRouter, the Anthropic address and key): no world token, model key, relay key or GitHub key reaches it.
- Each route's spend can be summed from the ledger (`spendFromLedger`, by `account` and time), so a restarted harness keeps counting toward the same caps.
- Chat retries now wait with jitter (half to one and a half times the delay).

## Amended 2026-12-18: the subscription becomes a fallback, capped at 12%

The developer's week stood at 42% used with the reset after the deadline, and most of that use was our own development sessions on Opus. To leave room for the work itself, the harness's share was cut from 25% to **12%** and the routes changed:

| Stage | First route | Fallbacks |
|---|---|---|
| implement | Claude Code on OpenRouter, Haiku 5.5 | subscription Haiku, then subscription Sonnet |
| change_edit | Claude Code on OpenRouter, Haiku 5.5 | subscription Haiku |
| discovery | OpenRouter Haiku 5.5 (about $0.03 a run) | NVIDIA Nemotron |
| examiner | NVIDIA Nemotron: a different model family from the builder, so the checks are not written by the builder's model | OpenRouter Haiku 5.5 |
| reader | NVIDIA Nemotron | OpenRouter Haiku 5.5 |

Until the course's OpenRouter key arrives, builds run on the subscription's Haiku and discovery on NVIDIA. The subscription cap starts at $1.50 API-equivalent and is set to 12% of the week after the first subscription build is measured against `/usage` before and after.

## Amended 2026-12-19: Nemotron dropped; the subscription behind OpenRouter everywhere; reasoning off

Contract-check attempts 13–14 showed Nemotron writing malformed JSON, failing lookups and taking up to 6.5 min per
answer, so the developer dropped it from every chain and authorised the subscription (still within 12%) as the
fallback for every stage. Larkspur attempts 2–3 then showed Haiku 5.5 on OpenRouter reasoning adaptively on hard
prompts, with the reasoning counted against `max_tokens` (the mold reply came back cut off, then empty); every
OpenRouter chat route now sends `reasoning: {enabled: false}`.

| Stage | First route | Fallback |
|---|---|---|
| discovery, examiner, reader | OpenRouter Haiku 5.5, reasoning off | subscription Claude Code chat (`claude -p`, no tools, empty folder), Haiku |
| implement | Claude Code on OpenRouter, Haiku 5.5 | subscription Haiku, then subscription Sonnet |
| change_edit | Claude Code on OpenRouter, Haiku 5.5 | subscription Haiku |

**Consequence:** the examiner is now the builder's model family. The separation that remains is of inputs (the examiner
sees the mold, never the code; the builder sees failing check names, never the checks); `CLAIMS.md` (G3) discloses it.
The subscription cap was never calibrated against `/usage` (no subscription build ran).
