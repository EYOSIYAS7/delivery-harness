# Sim Hours reaches the harness through the Relay transport

On 2026-12-15 Check health on the HTTPS endpoint (`https://voyage-customs-sash.ngrok-free.dev/mcp`) failed twice with `endpoint_unreachable` and no HTTP status, while the same address answered calls from elsewhere, and ngrok's request log showed nothing from Sim Hours: Sim Hours could not reach, or would not use, the ngrok free domain. The contract recommends Relay for laptops, so the harness connects out to Sim Hours' relay MCP server (`/api/mcp/relay`, bearer `swrelay.v1.…` key) and loops `endpoint_inbox_next` → `endpoint_inbox_ack` → handle → `endpoint_reply`.

Calls taken from the relay go to the same front-door tool handlers (`FrontDoorTools`) as HTTPS calls, so both transports answer alike; the HTTPS front door still listens locally. Each item's reply is stored by `message_id`, so an item offered again is answered the same and not handled twice; the tools' own keys (`order_id`, `request_id`) remain the guarantee of exactly once. Over the relay the release record leaves out `webhook_url` and `endpoints`, and webhooks arrive as inbox items of kind `webhook`.

## Consequences

The relay's item fields are not published. The adapter reads the tool name and arguments, and a webhook's envelope, from several likely places, and records every item (tokens, secrets and keys redacted) in `records/relay/items.jsonl`, so the first Check contract shows the real shape and the reader can be narrowed. Nothing over the relay is signed, so the Standard Webhooks checks do not apply there.
