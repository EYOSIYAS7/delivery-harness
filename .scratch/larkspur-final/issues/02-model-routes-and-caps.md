# 02: Model routes with caps and fallbacks

**What to build:** One module that runs a model call on a named route and returns text, tokens, cost and cost kind: `subscription` (Claude Code headless on the developer's Pro login), `openrouter` (chat API, and Claude Code with `ANTHROPIC_BASE_URL=https://openrouter.ai/api`), `nvidia` (chat API). Each stage names its route and fallback in configuration. Spend is summed per route from the ledger; a route at its cap hands the call to its fallback. See spec "Model routing" and stories 4–7.

**Blocked by:** none (the OpenRouter key, spec open question 3, is needed only for its smoke test)

**Status:** done (2026-12-18), ADR 0010. Wiring each stage to the router comes with the stages (04, 07, 08, 10); the ticket reader moves onto it in 06. The OpenRouter smoke test waits for the key.

- [x] Chat call (OpenAI-compatible) for OpenRouter and NVIDIA, with a timeout, retries on temporary failures only, and token/cost read from the answer (`usage`; OpenRouter's cost field when present).
- [x] Claude Code call (no `--bare` on the subscription: it never reads the OAuth login): `claude -p --output-format json --model … --max-turns … --max-budget-usd …`, allowlisted tools, a wall-clock timeout, working folder given; returns `result`, `num_turns`, tokens, `total_cost_usd`. On the subscription the cost kind is `api_equivalent`; on OpenRouter `billed`.
- [x] Caps: subscription cap in API-equivalent USD (configurable; calibrated against `/usage`, spec open question 2); OpenRouter stops on a payment-required answer and is retired for the run.
- [ ] Prompts mark customer text, tool descriptions and people's answers as data (moved to the stages that write prompts: 04, 08).
- [x] Unit tests with a scripted fake model; one opt-in smoke test per real route, skipped without its settings.
- [x] ADR 0010: model routes, the 25% cap and the team's permission to use a personal subscription.
