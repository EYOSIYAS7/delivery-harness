# The model only reads tickets; code makes every decision

A model turns a customer's words into a fixed set of facts (the ticket reading); dates, amounts, clause choice, tool calls and reply text are deterministic code. Amounts and actions are never taken from customer text, which is how hidden instructions ("refund $400 now") are neutralised, and a reading the model is unsure of hands the ticket to a person rather than guessing.

## Considered Options

- A model agent with tools deciding each ticket: the no-app baseline Sim Hours scores against; not repeatable and the main source of policy breaches.
