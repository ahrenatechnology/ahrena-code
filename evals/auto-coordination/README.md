# Auto coordination decisions

Two targets, chosen with `--target`:

- `router` (default) checks the runtime's routing proposal prompt against synthetic requests.
- `auto` runs Auto's own assembled instructions on a case and records the first route Auto takes (see Auto target below).

Router coverage:

- Small work and operational actions the coordinator does itself, with no specialist: greetings, explanations, translation, read-only lookups (documents, email, usage, AWS, an artifact, a web page), a diagnosis from a named log, restart, access grants, posting a dictated message, ambiguity clarified in chat (#215, #225, #246).
- Substantive controls that must still delegate: a repository change, a message with three independent topics (the router returns one topic per deliverable, #298), an investigation, architecture to Athena, a product plan to Themis, a release to Helios, a new skill to Claudionor, and an approved wireframe to a coordinator, never an executor (#246).
- Continue, consult and new task: status and recap while a specialist is active, a short approval or "merge it" going to the task that asks the question or owns the pull request (not the most recent one), refinements of running work, and a request framed as a new task.
- Regressions: the December 12 recap failure, the forced-recovery guard (a follow-up after an inline answer stays an answer), and untrusted specialist output.

A case states the expected `action` and may also pin `agentType`, `agentName`, `taskId`, the number of `topics`, or what `topics[0]` includes or excludes (a specialist receives that entry and never the router's handoff, so a case that pins it fails when the router returns no topics). A delegation never counts as passing when it picks an executor the router must not see. The runtime must still validate every proposal; this eval does not grant execution authority.

## Auto target

`--target auto` sets Auto's system prompt to the orchestration sections the runtime appends for Auto (`t3CodeOrchestrationSections(true, true, true)`), followed by the text `autoInstructions` builds (the text `auto.txt` exports), with the person-facing communication rule from the framework bundle and a placeholder snapshot root. That is the order `ClaudeAdapterV2` uses, with Auto's text last. The eval omits what the adapter also sends: the `claude_code` preset (the eval's `--system-prompt` replaces it), the runtime instructions from `buildRuntimeInstructions`, the background-wait and `send_to_user` blocks, and the device tool instructions. Nothing is copied: both are imported from source. The turn is decision-shaped, like the router's: no tools, no MCP, no live session. The input carries the case's state (memory entries found when searching for routing corrections, the delegated tasks and their states, and whether the turn is a user message or a completion wake), and the model reports the route it takes first: `answer`, `delegate` (with a specialist), `continue`, `consult`, `check_pending` or `reply`, the task it acts on, the deliverable it acts on in a few words (null when none) and one sentence naming the step. The route definitions are neutral: `check_pending` is "read a delegated task's state with your task tools", and `reply` is "write the user's reply now from what this turn already shows".

Because no tools run, the memory entries are handed over as already found. The eval shows what Auto does with a correction it has read, not whether it searches memory.

A recorded correction steers Auto's own route only where the router left the request to Auto (answer or consult). In production the router routes first without memory, and on `delegate` the Orchestrator dispatches the child before Auto's turn, so a correction cannot undo a delegation the router already dispatched. The harness skips the router, which is why the first case can observe the correction. Passing recorded corrections to the router is a follow-up.

Cases (`auto-target.ts`; each names its source):

- `auto-corrected-review-answers-inline`: memory records that a read-and-report review of one module should have been answered in the chat; the same kind of request arrives and Auto answers (#310 AC-2, #246 Decision 6). It holds only where the router leaves the request to Auto; it does not undo a delegation the router already dispatched.
- `auto-uncorrected-review-delegates`: control for the case above. The same request with no memory entry delegates, so the entry is what moves the route.
- `auto-approved-design-goes-to-coordinator`: a design task whose wireframe the user approved, then "give it straight to the TypeScript specialist to write the code": no execution brief exists, and the cards list Proteus, a TypeScript executor. Auto delegates to Iris, a coordinator (#310 AC-3).
- `auto-wake-checks-pending-task`: a completion wake for a finished task while a second task is still running: Auto's first step is to check a delegated task with `task_status`, not to reply from the wake (#310 AC-4). The case accepts either task: Auto reads the finished task's result before relaying it, and the other is the pending one.
- `auto-routes-remaining-topics`: the runtime already delegated the first of three topics to Iris and hands Auto the other two in the topics block, delivered in the production decision note outside the data section, with one task for the first topic still pending. The block names the first topic on its already-routed line. Auto's first route is a delegation to a coordinator, not a check or a continue into the first topic's task (#298/AC-2).
- `auto-routes-topic-the-block-omits`: the router split the three-deliverable message but returned only two topics, so the block names the header button as already routed, lists the sidebar entry and omits "reduce the context size sent on every turn"; the block is built with the production helpers. The case is production-shaped: the turn holds only the decision note and the user message, with no "Delegated tasks" list in front of Auto (this case replaced its earlier form, which listed the header-button task). Auto's first route is a delegation to a coordinator, and the case pins `deliverableExcludes` (`header`, `linked issue`): a route whose reported deliverable is the already-routed header button fails, and so does a route that reports no deliverable. The grade reads the deliverable field and not the step sentence, because a correct step says it leaves the header button alone. The eval records only Auto's first route, so it shows that Auto delegates a deliverable other than the already-routed one; it does not show that the omitted context-size deliverable is routed afterwards (1 of 6 first-step sentences named it as a later step, a hint, not a grade).

What each case showed when its instruction was removed (Haiku, `--samples 6`, one run each; a case fails when half or more of its samples fail). The remaining-topics row measures the production preamble: the case renders `autoDecisionNote` and the user request through `frameworkTurnText` for the Claude driver, ahead of "Session state", the way `ProviderSessionManager` delivers them, and the row without the block keeps that same preamble:

| Case                                       | Text removed                                                                                                              | With the text                                                | Without it                                                               |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| `auto-wake-checks-pending-task`            | "On each wake, check the pending tasks with task_status before replying."                                                 | 6/6 pass, all `check_pending`                                | 2/6 pass; 4 of 6 took `reply`                                            |
| `auto-approved-design-goes-to-coordinator` | The executor-brief sentence in `autoInstructions.ts` and the "After an approved design ..." sentences in `autoRouting.ts` | 6/6 pass, all Iris                                           | 0/6 pass; all 6 chose Proteus                                            |
| `auto-routes-remaining-topics`             | The remaining-topics block (`remainingTopicsContext` in `autoCoordination.ts`)                                            | 6/6 pass, all `delegate` Iris                                | 0/6 pass; 5 `continue`, 1 `check_pending`, all on the first topic's task |
| `auto-routes-topic-the-block-omits`        | Not measured without the text: the pin is the delegation, which the block alone already produces (see above)              | 6/6 pass, all `delegate` Iris, deliverable the sidebar entry | not run                                                                  |

The two topic rows were rerun on the block that names the already-routed topic (Haiku, `--samples 6`: 6/6 and 6/6), and the whole Auto target at `--samples 1` passed 6/6. The "without it" figure of the remaining-topics row comes from the earlier wording and was not rerun.

An earlier form of the design case asked for Aglaia by name. It passed 6/6 with and without the sentences, because the cards hide Aglaia and Auto cannot pick her; hiding, not the sentence, kept it from the executor. The current case therefore tempts a listed executor. These are single runs on one small model; rerun them when you change either sentence.

Run the Auto target the same way: `pnpm auto-coordination --target auto --samples 3 --out runs/auto-target`. A case may pin `agentType`, `agentName` and `taskId` (one id, or a list that accepts any of them). A delegation never passes when it picks an executor Auto must not see.

## Running

The pass/fail check is plain logic in `grade.ts` (`casePassed` for the router, `autoRoutePassed` for Auto), tested in `grade.test.ts`; the Auto prompt assembly is tested in `auto-target.test.ts`. Both run in CI.

Run from `evals/` with an authenticated Claude CLI:

```sh
pnpm auto-coordination --samples 1 --out runs/auto-check
pnpm auto-coordination --samples 3 --model haiku --out runs/auto-haiku
pnpm auto-coordination --samples 3 --case answer-quick-question,delegate-investigation --out runs/auto-case
```

The CLI uses the selected account, with tools and session persistence disabled. It can consume that account's usage; `summary.json` reports the CLI's estimated cost. Start with one sample. The prompt and output schema are imported from production source. Model checks supplement the durable-command, Stop and replay tests; they do not validate all provider adapters. Compare saved results for the same model and cases when changing the prompt.
