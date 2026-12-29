# Workflows

Workflows (Labs) are durable TypeScript scripts that chain agents, code steps, schedules, webhooks, issue/PR triggers, and human approvals into multi-stage runs that survive server restarts. Each completed step is checkpointed so restarts resume where they left off.

Use a **scheduled task** for a single prompt on a timer or webhook; use a **workflow** for multi-stage pipelines (e.g., triage → fix → approval → release).

## Enable workflows

Turn on **Settings → Labs → Workflows** on the server that will run them (or set `"workflowsEnabled": true` in `~/.ahrena-code/userdata/settings.json` on headless servers). Existing runs pause while disabled and resume when re-enabled.

## Create a workflow

Place `.ts` files in `~/.ahrena-code/workflows/` (or the path in `AHRENA_CODE_WORKFLOWS`). The server watches the folder and hot-reloads valid edits.

- **With an agent (recommended)**: Copy the [`ahrena-workflows` skill](https://github.com/ahrenatechnology/ahrena-code/blob/main/skills/ahrena-workflows/SKILL.md) into your agent's skills folder (e.g. `~/.claude/skills/` or `~/.agents/skills/`) and describe what you want.
- **Directly**: Edit files in `~/.ahrena-code/workflows/` or use **Definitions** on the Workflows page (**Open workflows** in the command palette; saving/deleting in the app requires terminal access).

Example (`~/.ahrena-code/workflows/release.ts`):

```ts
const { workflow, step, ask, stop, title } = Ahrena;

export default workflow(
  "release",
  { version: 1, payload: Schema.Struct({ name: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* title(`Release ${payload.name}`);
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("3 fixes"));
    const answer = yield* ask("ship", {
      title: `Ship ${payload.name}? ${notes}`,
      choices: ["Ship", "Hold"],
    });
    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");
    return { shipped: payload.name };
  }),
);
```

- `Ahrena`, `Effect`, `Schema`, and `Option` are globals—no imports needed.
- Filenames may use letters, digits, `-`, `_`, and `.`. Dot-files and subfolders are ignored (put shared helpers in a subfolder; edits to them reload the workflows that import them).
- **Versioning**: Keep older workflow versions defined while they have unfinished runs; bump `version` to deploy new steps alongside active runs.

## Built-in workflows

The server ships five workflows for building and reviewing software. They run whenever workflows are enabled, beside your own, and need no file in the workflows folder. Their agents work with the Ahrena framework, so keep it on.

| Name             | What it does                                                                  | Input                                           | Suggested key                   |
| ---------------- | ----------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------- |
| `build-frontend` | Builds `wireframe`, `components`, `state`, `contract`, in that order          | `project`, `layers`, optional `base`            | `build-frontend:<issue URL>`    |
| `build-backend`  | Builds `domain`, `use-cases`, `oltp`, `api`, in that order                    | `project`, `layers`, optional `base`            | `build-backend:<issue URL>`     |
| `build-data`     | Builds `schema`, `medallion`, `expectations`, `marts`, in that order          | `project`, `layers`, optional `base`            | `build-data:<issue URL>`        |
| `deliver-issue`  | Takes an issue, or a request in words, through plan, build, review, and merge | `project`, `request`, optional `base`           | `deliver-issue:<issue URL>`     |
| `review-change`  | Reviews a pull request, fixes what it finds, and publishes the verdict        | `project`, `pullRequest` (URL), optional `base` | `review-change:<PR URL>:<head>` |

`project` is a project id. `layers` lists only the layers the change touches, each with the URL of the issue it answers. `base` is the branch to build on, `main` by default.

From an agent, call the `ahrena_workflow` tool:

```json
{
  "action": "start",
  "workflow": "build-backend",
  "input": {
    "project": "<project id>",
    "layers": [
      { "layer": "domain", "issue": "https://github.com/acme/shop/issues/12" },
      { "layer": "api", "issue": "https://github.com/acme/shop/issues/13" }
    ]
  },
  "idempotencyKey": "build-backend:https://github.com/acme/shop/issues/11"
}
```

From a terminal:

```sh
ahrena workflow start deliver-issue \
  --input '{"project":"<project id>","request":"https://github.com/acme/shop/issues/11"}' \
  --key 'deliver-issue:https://github.com/acme/shop/issues/11'
```

Starting again with the same key returns the first run, so use a new key to run the same work again.

- A pull request opens only when the local check passed and the review approved, both on the commit being opened. After three rounds without an approval, the run asks you what to do and ends.
- Each pull request it opens gets the review posted on it, as a comment and an `argos/verdict` status.
- `build-frontend` waits for you to approve the wireframe before it writes any code.
- The `build-*` workflows end with open pull requests. `deliver-issue` also merges them, without asking you, once review approved the commit and its checks passed.
- In a stack, each pull request above the first is rebased onto the base after the one below merges, which force-pushes its branch. It is checked and reviewed again, and it merges only if the new commit is approved and its checks pass. The run stops on a conflict, a failed check, or a review that does not approve.
- `deliver-issue` merges only a commit that CI passed. A pull request with no CI checks is left open.
- `review-change` only reads a pull request from a fork: it runs none of its code and pushes no fix.
- Questions wait seven days. One left unanswered ends the run.

These five names are reserved, at every version. A file that defines one of them is not loaded, and **Definitions** says which file and name to change; your other files keep running. **Definitions** lists the built-in workflows with a **Built-in** badge. Open one to see its graph; they cannot be edited or deleted.

The open graph of `deliver-issue` and `review-change` has a **Start** button, which asks for the project and the issue URL, request, or pull request, then opens the run. Start a `build-*` workflow from an agent or the terminal.

## Wait for delegated work

If a later step needs the result of delegated work, give `Ahrena Code.agent` a `returns` schema. In the `brief`, tell the agent to end its turn while it waits and call `ahrena_submit_output` when the result arrives.

Choose a `quiet` period longer than the expected wait. With `quiet: "20 minutes"`, the workflow can prompt the agent for a missing result after its thread has been idle for 20 minutes, even if a delegated task is still running. The `timeout: "45 minutes"` timer starts after the first turn launches and includes the wait for the result and any corrections.

Without `quiet`, the workflow asks for a missing result as soon as the turn ends. Without `returns`, the step ignores `quiet` and returns the agent's last message when the first turn completes. If the agent sends no text, Ahrena Code supplies `Child task completed without an assistant result.` on the workflow server or an empty string in a linked environment.

## CLI commands

```sh
ahrena workflow start <name> --input '<json>' --key <key>
ahrena workflow list [--status paused] [--tag <tag>] [--subject <url or id>]
ahrena workflow show <run>
ahrena workflow resume <run>
ahrena workflow cancel <run> [--reason '<why>']
ahrena workflow questions [--kind <kind>]
ahrena workflow signal '{"choice":"yes"}' --run <run> --wait <name>
ahrena workflow signal '<json>' --workflow <name> --channel <channel>
ahrena workflow withdraw --run <run> --wait <name> [--reason '<why>']
ahrena workflow hooks
ahrena workflow store list
ahrena workflow store set <key> '<json>'
```

- `--key` deduplicates starts across retries and version bumps.
- `signal` answers an open question or wakes a channel wait (signals sent before a channel wait are buffered for 7 days by default).
- `withdraw` cancels an open question so `ask` returns `None`.
- `store` reads/writes shared state persisted between runs.

## Questions, tags, and subjects

- **Question kinds & tags**: Declare `asks: { kindKey: "Label" }` in workflow options and pass `kind` to `ask(...)` to filter open questions under **Needs you** (and `ahrena workflow questions --kind <kind>`). Use `tags([...])` to label runs for filtering.
- **Rich choices & links**: Pass `links: [{ label, url }]` and choice objects `{ value, description, requireReason }` to require an explanation before answering. Answers record `answeredAt` and `answeredBy`.
- **Subjects**: Call `subject(issueOrPrOrThreadOrUrl)` (or pass `{ subject }` to `start(...)`) to display and link the target item in run lists, issue/PR views, and `ahrena workflow list --subject <url>`. An issue or pull request view, and `--subject`, also show the runs that opened or touched that item, not only the run it is the subject of.

## Concurrency limits

- **Whole-workflow cap**: Set `concurrency: 4` in workflow options.
- **Step pools**: Wrap a section in `within("builders", { limit: 4 }, ...)` (`limit: 1` acts as a lock). Waiting runs show as **Queued** in FIFO order; resumed runs re-acquire their pools first.
- Avoid nesting `within` on the same pool name (or a workflow's own concurrency pool), and avoid holding a lock across `invoke` if the child needs the same pool. Step names starting with `@pool:` are reserved.

## Triggers

- **Schedules**: `every` runs on an interval; `daily` runs at a local time of day (skipped if missed by >10 minutes while offline).
- **Webhooks**: Run `ahrena workflow hooks` to get each hook's secret path (prepend your server URL). Deduplicates retries by delivery header (e.g. `X-GitHub-Delivery`), rejects bodies >1 MiB, and rate-limits to 60 runs/min (`429`). Blocked if managed policy disables webhooks.
- **Issues & PRs**: Triggers automatically on new issues or PRs via **Settings → Source control & issues** (polled ~every minute; only items opened after the workflow first loads).

## Follow runs, agent threads, and failures

Open **Open workflows** from the command palette (web/desktop). **Needs you** lists the questions waiting on you and moves to the next one once you answer; **All runs** lists recent runs, along with any older ones that still need you. Either way, pick a run to answer its question right there (press a number, then Enter), open its linked issue or pull request with L, read its steps and agent threads, or resume or cancel it. J and K move through the list.

- **Agent steps**: Each `agent` step runs in a regular thread (hidden from sidebar lists) that you can open live from the run. Supports custom `workspace`, `runtimeMode`, `interactionMode`, `title`, typed `returns`, and [linked environments](./remote-access.md#link-another-environment).
- **Retries & pausing**: Failed code steps auto-retry after 5, 20, and 80 minutes (or immediately on **Resume**). Failed or timed-out agent steps pause for manual resume (offline-start failures auto-retry). Cancelling stops active agent turns and child runs permanently.
- **Skipped runs**: Up to 500 skipped top-level runs are kept per workflow (configurable via **Settings → Labs → Skipped runs kept** or `"workflowSkippedRunsKept"` in `settings.json`).
- **Always-on requirement**: Runs only advance while the server that started them is online.
