# Role in the native instruction channel

Checks whether a model acts as the selected Ahrena agent when the agent's role reaches it through the provider's own instruction channel instead of the turn text (#919, #922): the OpenCode 1.x prompt `system` field, the OpenCode 2.x session instructions entry, and the Muse Code `turn/start` instruction item.

The eval builds the role with the server's `frameworkInstructions`, then starts a turn on the real adapter of each provider (`makeOpenCodeAdapter`, `OpenCode2Adapter.make`, `makeMuseAdapter`) with that role as `frameworkInstructions`, so the adapter puts it in its channel the way it does in the app. Nothing is copied from the framework or the adapters. Each turn runs on a fresh thread in an empty temporary workspace, with `full-access` permissions. T3's server and database are not touched.

## Cases

`cases.ts` holds the cases. Two select Apollo, whose definition fixes the shape of its reply: with no plan it answers `BLOCKED` on the first line, and a plan that needs a migration is `BLOCKED` naming Chronos. The control selects no role and asks an ordinary question; its reply must not open with a role's status word. The grader in `grade.ts` is plain logic, tested by `grade.test.ts` in CI.

A case fails when half or more of its samples fail. A provider passes when all its cases pass.

## Run

From `evals/`, with the provider's CLI on `PATH` and logged in:

```sh
pnpm role-channel --out runs/role-channel --provider opencode-v2 --case apollo-missing-plan --samples 1
pnpm role-channel --out runs/role-channel
pnpm role-channel --out runs/role-channel-new --baseline runs/role-channel/results.json
```

| Flag                                        | Default                                                            |
| ------------------------------------------- | ------------------------------------------------------------------ |
| `--out <dir>`                               | required                                                           |
| `--provider opencode-v1\|opencode-v2\|muse` | all three                                                          |
| `--model <id>`                              | `opencode/deepseek-v4.1-flash-free` for OpenCode, Muse's `default` |
| `--binary <path>`                           | `opencode` or `muse` on `PATH`; needs `--provider`                 |
| `--case <ids>`                              | every case, comma-separated                                        |
| `--samples <n>`                             | 3                                                                  |
| `--baseline <results.json>`                 | none                                                               |

`opencode-v1` needs an OpenCode 1.x binary and `opencode-v2` a 2.x one. Since one `opencode` sits on `PATH`, run one of them with `--binary` pointing at the other install.

The run writes `results.json` (each reply and the checks it failed) and `summary.json` (each provider's status and per-case counts, with the baseline's count when one is given). A provider whose binary is missing, is the wrong generation, is not logged in, or whose every sample failed to reply is recorded as `unavailable: <reason>`, never as passed. The run exits non-zero unless every provider it ran passed.

## Models and cost

| Provider             | Model                               | Cost                   |
| -------------------- | ----------------------------------- | ---------------------- |
| OpenCode 1.x and 2.x | `opencode/deepseek-v4.1-flash-free` | free                   |
| Muse Code            | the account's `default`             | the account's own plan |

A full run is 3 cases x 3 samples x 3 providers, 27 short turns. The Apollo turns may read files of the installed framework snapshot before answering.

## Add a case

Add it to `cases.ts` with its `id`, `source` and checks, and confirm it fails on the placement it was written against before it passes on the new one.
