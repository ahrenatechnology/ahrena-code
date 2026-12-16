# Auto coordination decisions

Checks the runtime's routing proposal prompt against synthetic requests. Coverage:

- Small work and operational actions the coordinator does itself, with no specialist: greetings, explanations, translation, read-only lookups (documents, email, usage, AWS, an artifact, a web page), a diagnosis from a named log, restart, access grants, posting a dictated message, ambiguity clarified in chat (#215, #225, #246).
- Substantive controls that must still delegate: a repository change, several independent topics (delegated as one task, since per-topic splitting belongs to the runtime plan #298), an investigation, architecture to Athena, a product plan to Themis, a release to Helios, a new skill to Claudionor, and an approved wireframe to a coordinator, never an executor (#246).
- Continue, consult and new task: status and recap while a specialist is active, a short approval or "merge it" going to the task that asks the question or owns the pull request (not the most recent one), refinements of running work, and a request framed as a new task.
- Regressions: the December 12 recap failure, the forced-recovery guard (a follow-up after an inline answer stays an answer), and untrusted specialist output.

A case states the expected `action` and may also pin `agentType`, `agentName` or `taskId`. A delegation never counts as passing when it picks an executor the router must not see. The runtime must still validate every proposal; this eval does not grant execution authority.

Run from `evals/` with an authenticated Claude CLI:

```sh
pnpm auto-coordination --samples 1 --out runs/auto-check
pnpm auto-coordination --samples 3 --model haiku --out runs/auto-haiku
pnpm auto-coordination --samples 3 --case answer-quick-question,delegate-investigation --out runs/auto-case
```

The CLI uses the selected account, with tools and session persistence disabled. It can consume that account's usage; `summary.json` reports the CLI's estimated cost. Start with one sample. The prompt and output schema are imported from production source. Model checks supplement the durable-command, Stop and replay tests; they do not validate all provider adapters. Compare saved results for the same model and cases when changing the prompt.
