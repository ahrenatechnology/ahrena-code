# Auto coordination decisions

Checks the runtime's routing proposal prompt against synthetic requests: small requests and read-only lookups the coordinator answers itself (#215, #225) with substantive controls that must still delegate, the December 12 recap failure, status while a specialist is active, related and unrelated work, intake, and untrusted specialist output. The runtime must still validate every proposal; this eval does not grant execution authority.

Run from `evals/` with an authenticated Claude CLI:

```sh
pnpm auto-coordination --samples 1 --out runs/auto-check
pnpm auto-coordination --samples 3 --model haiku --out runs/auto-haiku
pnpm auto-coordination --samples 3 --case answer-quick-question,delegate-investigation --out runs/auto-case
```

The CLI uses the selected account, with tools and session persistence disabled. It can consume that account's usage; `summary.json` reports the CLI's estimated cost. Start with one sample. The prompt and output schema are imported from production source. Model checks supplement the durable-command, Stop and replay tests; they do not validate all provider adapters. Compare saved results for the same model and cases when changing the prompt.
