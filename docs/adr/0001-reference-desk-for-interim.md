# Interim run served by a hand-written reference desk, not a harness-built product

For the Wednesday Halden Trail run, `deliver` is answered by a hand-written refund app (the reference desk) that the harness starts and routes to as a real version, with R1–R12 in code and a model only for reading tickets. The final rubric scores any product repository "made by a person" at 1, so the reference desk lives in the harness repository as labelled scaffolding and is never presented as the Halden Trail product repository; before Saturday the harness builds that repository itself, and the reference desk becomes the examiner's oracle for checking it.

## Considered Options

- Harness generates the app on Wednesday: closest to the final, too risky for a two-day deadline.
- A model answers each delivery from the brief with no app: cheapest, but no deterministic money rules and no exercise of version switching.

## Consequences

Interim release records name the harness repository and the harness commit that holds the reference desk, with notes saying so; the harness repository therefore needs a remote before Wednesday.
