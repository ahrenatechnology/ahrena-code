# Auto coordination decisions

Two targets, chosen with `--target`:

- `router` (default) checks the runtime's routing proposal prompt against synthetic requests.
- `auto` runs Auto's own assembled instructions on a case and records the first route Auto takes (see Auto target below).

Router coverage:

- Small work and operational actions the coordinator does itself, with no specialist: greetings, explanations, translation, read-only lookups (documents, email, usage, AWS, an artifact, a web page), a diagnosis from a named log, restart, access grants, posting a dictated message, ambiguity clarified in chat (#215, #225, #246).
- Substantive controls that must still delegate: a repository change, several independent topics (delegated as one task, since per-topic splitting belongs to the runtime plan #298), an investigation, architecture to Athena, a product plan to Themis, a release to Helios, a new skill to Claudionor, and an approved wireframe to a coordinator, never an executor (#246).
- Continue, consult and new task: status and recap while a specialist is active, a short approval or "merge it" going to the task that asks the question or owns the pull request (not the most recent one), refinements of running work, and a request framed as a new task.
- Regressions: the December 12 recap failure, the forced-recovery guard (a follow-up after an inline answer stays an answer), and untrusted specialist output.

A case states the expected `action` and may also pin `agentType`, `agentName` or `taskId`. A delegation never counts as passing when it picks an executor the router must not see. The runtime must still validate every proposal; this eval does not grant execution authority.

## Auto target

`--target auto` sets the text `autoInstructions` builds (the text the runtime gives Auto and `auto.txt` exports) as the system prompt, with the person-facing communication rule from the framework bundle and a placeholder snapshot root. Nothing is copied: the text is imported from `apps/server/src/ahrena/`. The turn is decision-shaped, like the router's: no tools, no MCP, no live session. The input carries the case's state (memory entries found when searching for routing corrections, the delegated tasks and their states, and whether the turn is a user message or a completion wake), and the model reports the route it takes first: `answer`, `delegate` (with a specialist), `continue`, `consult` or `check_pending`, the task it acts on and one sentence naming the step.

Because no tools run, the memory entries are handed over as already found. The eval shows what Auto does with a correction it has read, not whether it searches memory.

Cases (`auto-target.ts`; each names its source):

- `auto-corrected-review-answers-inline`: memory records that a read-and-report review of one module should have been answered in the chat; the same kind of request arrives and Auto answers (#310 AC-2, #246 Decision 6).
- `auto-uncorrected-review-delegates`: control for the case above. The same request with no memory entry delegates, so the entry is what moves the route.
- `auto-approved-design-goes-to-coordinator`: a design task whose wireframe the user approved, then "go ahead and implement it": Auto delegates to Iris, a coordinator, never to an executor (#310 AC-3).
- `auto-wake-checks-pending-task`: a completion wake with a delegated task pending: Auto's first step is to check that task before replying (#310 AC-4). This case guards the behaviour; removing the single "On each wake, check the pending tasks" sentence does not flip it, because the rest of the instructions also route status through `task_status`.

Run the Auto target the same way: `pnpm auto-coordination --target auto --samples 3 --out runs/auto-target`. A case may pin `agentType`, `agentName` and `taskId`. A delegation never passes when it picks an executor Auto must not see.

## Running

The pass/fail check is plain logic in `grade.ts` (`casePassed` for the router, `autoRoutePassed` for Auto), tested in `run.test.ts`; it runs in CI.

Run from `evals/` with an authenticated Claude CLI:

```sh
pnpm auto-coordination --samples 1 --out runs/auto-check
pnpm auto-coordination --samples 3 --model haiku --out runs/auto-haiku
pnpm auto-coordination --samples 3 --case answer-quick-question,delegate-investigation --out runs/auto-case
```

The CLI uses the selected account, with tools and session persistence disabled. It can consume that account's usage; `summary.json` reports the CLI's estimated cost. Start with one sample. The prompt and output schema are imported from production source. Model checks supplement the durable-command, Stop and replay tests; they do not validate all provider adapters. Compare saved results for the same model and cases when changing the prompt.
