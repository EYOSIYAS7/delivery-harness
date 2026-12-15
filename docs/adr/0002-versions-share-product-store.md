# App versions run as separate processes and share one product store

Each version of a product runs as its own child process on its own port; a switch starts the new one, waits for health, flips the live-version pointer, and lets the old one drain. Product data (pending approvals, money idempotency keys) lives in one store per product that every version reads and writes, not one per version, so an `approval.decided` arriving after a switch finds the approval the old version requested and a duplicate cannot pay twice across versions.

## Consequences

A version's data shape cannot change incompatibly within one product's life without a migration both versions tolerate.

The live pointer is kept in the harness store; a product's first version is released by pointing it at that version (there is nothing to switch from or drain). When the harness restarts, it starts each product's live version again before resuming orders, since the version processes end with the harness.
