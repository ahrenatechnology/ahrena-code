# Providers

Provider protocols, account ownership, permissions, and capabilities belong at the
[adapter boundary](../../packages/provider-core/src/server/ProviderAdapter.ts). Orchestration and
clients read declared capabilities, never provider names.

## Identity and integration shape

- **App IDs are primary; provider IDs are refs.** Never match native provider IDs globally without
  provider/session/thread scope, and never let child provider turn completions close a parent run.
- **Route by provider instance, not driver kind.** Session state, catalogs, and credentials belong
  to a provider instance so two accounts on the same driver cannot share mutable state. Strip
  ambient credentials the instance did not configure.
- **Strict ACP compliance for non-first-party agents.** Generic
  [ACP Registry](../user/providers-acp.md) and local ACP commands follow the ACP specification
  strictly—never deviate from the spec or add agent-id checks, vendor extensions, or
  driver-specific workarounds in the shared ACP adapter for non-first-party agents. If an upstream
  ACP agent deviates from or lacks part of the spec, let orchestration degrade through capabilities
  rather than special-casing it here. Dedicated ACP flavors (over `packages/provider-acp`) are
  reserved for first-party drivers that need behavior outside the ACP spec; native
  `ProviderAdapter` adapters are only for non-ACP protocols.
- **Package boundaries.** Providers live in `packages/provider-<name>` (see
  [Pi](../../packages/provider-pi) as reference). Server code imports only
  `@t3tools/provider-core/server/*`, contracts, and shared, reaching host capabilities through
  `ProviderHost` rather than `apps/server`. Client definitions (`./client`) must stay browser- and
  React Native-safe.

## Choose the integration shape

The generic ACP integration excludes per-agent branches, private vendor RPC or HTTP calls, and
readers for a vendor CLI's credentials or history. A dedicated driver requires a maintainer's
explicit decision to own that integration. Existing exceptions establish no precedent.

Decline workarounds for agents that violate the ACP spec and ask the author to file an issue with
the agent's maintainer, including a minimal protocol transcript and the relevant spec section.
Missing portable capabilities belong upstream in ACP. Vendor-neutral primitives, including shared
ACP text generation and user-hosted HTTP quota sources, are welcome.

A misleading permission guarantee in Ahrena is a Ahrena bug. Correct the shared behavior so the capability
and permission claims match what the protocol can enforce.

## Honest capabilities and permissions

- **Declare only what the provider actually supports.** Turn off fork, rollback, steering, or
  subagent capabilities the provider lacks so orchestration degrades cleanly (for example, portable
  context handoff for forks). A capability left enabled that fails at runtime is a bug.
- **Never emulate missing permission modes.** Expose only modes the provider enforces natively; do
  not fake a mode by auto-answering approvals in Ahrena. Unoffered stored modes fall back to Supervised.
  Pass native approval and question option IDs through unchanged, and ensure every request can be
  declined.
- **Hide plan mode unless it produces proposed-plan cards.**
- **Startup phases come from real signals.** An adapter reports the step a starting turn is on as
  `startupPhase` on its provider session, and only when the protocol says so: a notification or an
  awaited request with one meaning, never a timer. Clear it the moment the provider can be doing
  something else. Clients show it until the run's first output. A session that serves several
  threads names the one it describes with `startupPhaseThreadId`.
  Before a turn opens, even before the server has the send, clients show "Starting" only when the
  session is not live or reports a phase. A live session with no process reports `launch` while no
  turn is open; an open turn, even one being stopped, would read it as starting.
  Nothing an adapter emits during `openSession` is visible, because the session is not attached yet.
  Turn start republishes `runtime.providerSession`, so a phase that spans it must be on that record.
- **Reject conversation rollback before touching files** when the provider cannot roll back its
  conversation (see [checkpoints](./01_architecture.md#turn-completion-and-checkpoints)).

## Capability parity across providers

Ahrena Code is a harness for any coding agent, not a Claude Code front end with extras. An agent
capability that works on one provider and silently not on another makes the product depend on
which model the user picked, so a change is held to these conditions:

1. **Every agent capability reaches every provider.** A capability an agent uses or a user triggers
   (a tool, a guard, a prompt section, memory, steering, quota accounting) works the same on each
   provider adapter. The provider-neutral part (the table, the policy, the setting) lives outside
   the adapters, and each adapter only wires it in.
2. **A different mechanism is not a reason to skip a provider.** When a provider offers the
   capability through another mechanism, implement it there. For example, `gh` steering runs as a
   PreToolUse hook on Claude (`Adapters/claudeGhApiGuard.ts`) over the neutral table in
   `githubToolGuard.ts`; on Codex the same table belongs in its command-approval path
   ([#724](https://github.com/ahrenatechnology/ahrena-code/issues/724)).
3. **The only exception is a provider that cannot support it.** That is a provider whose protocol or
   CLI offers no mechanism for the capability at all, shown by its documentation or protocol, not
   one whose mechanism is merely different or unfamiliar.
4. **A gap is declared in the pull request, with its follow-up issue.** A pull request that leaves
   a provider out says in its `## Providers` section which provider, why it cannot be covered, and
   links the follow-up issue that tracks it. Where the gap is user-visible, the user doc for the
   feature says so too.
5. **An undeclared provider-only capability is a defect.** "Claude only" in a commit, a pull
   request or the code, without the declaration of condition 4, requests changes in review,
   however small the change.

The `Provider parity` workflow ([provider-parity.cjs](../../.github/scripts/provider-parity.cjs))
decides the mechanical part: a pull request that changes a provider-named file, or says a
capability is for one provider only, fails until its `## Providers` section is filled in and every
gap it names links an issue. Whether a claimed gap is genuine (condition 3) and whether another
mechanism exists (condition 2) is the reviewer's judgment, made from the provider's documentation.

The rule covers capabilities Ahrena gives agents. It does not ask Ahrena to wrap every feature of a
provider's own product, nor to show identical options where providers expose different native ones.

The selected agent's canonical instructions follow condition 2. The session manager resolves them
once per turn (`frameworkInstructions` in `apps/server/src/ahrena/frameworkRuntime.ts`) and hands
them to the adapter. Claude Code and Codex carry them in their own instruction channel, which
`frameworkTurnText` in the same file recognises by driver name. OpenCode (system prompt on v1,
session instructions entry on v2) and Muse (a separate instruction input item) carry them in their
own instruction channel too, which those adapters declare with `carriesFrameworkInstructions`. On
an Ahrena Auto turn, such a channel receives only the role: the router's decision note restates the
user's message, so it stays in the turn text. Every other adapter receives the instructions bound to
the turn text, because its protocol has no instruction channel that can change per turn.
That is condition 3, and the evidence for each is:

- **ACP agents** (the registry, Grok among them, and Kiro and fx): ACP's `session/prompt` carries
  only content blocks, with no system or developer field.
- **Antigravity**: its only system-prompt hook is `_meta.antigravity.systemPrompt.append` on
  `session/new`. It is fixed for the session, so it cannot follow a role that changes within a
  thread.
- **Cursor**: the SDK's run takes one message and no system context (`acceptsSystemContext: false`).
- **Pi**: system prompt text reaches Pi only through the `before_agent_start` hook of the extension
  loaded when the process starts, and its `prompt` RPC carries only the message.

A slash command is never bound, so that the provider still expands it.

## Process, setup, and security boundaries

- **Health checks must stay passive.** Background status and model probes must never open a session
  that starts MCP servers, runs hooks, or launches a login flow. Reserve heavier probes for explicit
  refresh or setup.
- **Updates run only through a provably owning installer.** Prove ownership from the resolved
  executable path (or use a self-updater that checks its own install); leave ambiguous, pinned, or
  read-only installs (such as Nix) manual-only.
- **Attachments stay outside the project workspace.** Never copy uploads into the project tree to
  bypass a provider's sandbox or approval rules.
- **Ahrena MCP tools.** Inject the thread's authenticated MCP server so agents can reach Ahrena tools, and
  keep turns working if that server is unreachable.

Codex allows one writer per thread, through an OS lock on an empty file in
`CODEX_HOME/thread-writer-locks`, and other Codex clients share that home by default. Ahrena stays
in the shared home and reports who holds the lock. A home of its own would hide every existing
thread. A home that keeps only the locks private would let two processes write one rollout.

An app-server can outlive an Ahrena server that crashed, still holding its lock. Ahrena stops one only
when it recorded that process at spawn, the start time still matches, and the recording server is
gone, and it logs each one it stops. A start time that cannot be read in time proves nothing either
way: the process is left running and the record kept. A command line or binary path never proves
ownership: other builds launch Codex the same way.

## Auto's web-read boundary

Auto picks the URLs it fetches while the turn may hold private text, and a page can steer it. So an
Auto fetch runs only for an address a person wrote, a search of the turn found or a fetch was
redirected to. An allowed fetch goes out in the spelling it was given in, not the model's: a page
could ask for one address many times, each time percent-encoding other letters, and read private text
from its log. Which of several given addresses the model opens, and how often, is still its choice, so
a site can learn a little from that. The decisions are in
[`autoOutcome.ts`](../../apps/server/src/ahrena/autoOutcome.ts).

- Only a provider with a pre-tool hook (Claude) enforces this. Other providers' Auto turns are
  unchecked, and so are shell, browser and MCP reads.
- The checks wrap the answer guard and allow nothing it refuses.
- Provenance comes from structured tool responses, never from a query or prompt the model wrote.
- A link in a fetched page's text grants nothing. That text is a model's answer to the fetch prompt,
  so a page could have private text printed back as its own link.
- An address a person wrote or a search found is not checked for memory text, secrets or personal
  data: the person or the search engine produced it, not the model. A commit hash or an email in it
  is part of the link. Text in a user message that an agent, a schedule or the runtime wrote grants
  nothing, and neither does an answer to a question, which is stored with the model's question.
- A redirect target is still checked, and so is anything else. These checks run before provenance.
- The first of them is the host name: ASCII letters, digits, hyphens and dots, with no `xn--` label,
  both as written and as parsed. A host can be respelled in many ways that the URL parser reads as
  one, or that hide a value from the other checks, so they are refused rather than read. The parsed
  host is not enough, since the parser folds full-width letters and `\u3002` into ASCII. An
  internationalized site therefore opens only from a person's message or a search result.
- A refusal and its log hold nothing of the address, only which check refused it, so neither can
  repeat what a check caught or the record of memory text read missed.
- Known limits. A bare domain in a person's message ends at a soft hyphen, another invisible
  character, a decomposed accent or a typographic hyphen (U+2010, U+2011, U+2013, U+FF0D), so
  `my<U+2010>site.com/a` grants `site.com/a`, exactly as an address the person wrote. The secret and
  personal-data detectors do not normalise text: in the path, query or fragment of a redirect target
  they can miss any secret or personal datum written in full-width or other compatibility characters,
  or split by an invisible character. The host is covered by the host rule above. A CPF with
  separators in unusual places (`529-982-247-25`) is not caught in a redirect target. A redirect
  target that is a private or loopback IPv4 address is not refused by these checks.
- An address over 2000 characters is refused before any check, given ones included, and one call has
  at most 16000 characters of addresses checked. The checks grow with the square of the length.

## Model manifest

The bundled [`model-manifest.json`](../../apps/server/src/provider/model-manifest.json) enables
offline startup while remote fetches from `main` update metadata between releases. A bundled
manifest outranks the cached remote copy by `updatedAt`, so **bump `updatedAt` on every edit**.
Declare broken-version minimums in the manifest policy rather than as driver constants. Test catalog
and adapter semantics with synthetic model names so adding a model never requires duplicating config
in tests.

## Cross-provider traps and testing

Prove adapter behavior with replay fixtures recorded from the real provider and replayed through the
real orchestrator, adapter, and projections. Hand-written protocol frames guess at wire behavior; use
unit tests for pure logic and failure paths a real provider cannot trigger on demand. Drive new
adapter tests through `@t3tools/provider-testing/adapterHarness`, wire every `ProviderAdapter`
into `@t3tools/provider-testing/adapterContract` for shared lifecycle and fault conformance, and
reuse `@t3tools/provider-acp/testing` (`makeAcpContractDriver`, `AcpScript`) across ACP flavors
instead of copying runtime stubs or JSON-RPC frame builders.

Traps that have broken multiple adapters:

- **Lazy config advertisement.** Providers often advertise options only after a session opens or a
  model runs. Wait for advertisement before applying settings, and skip unoffered stored options
  rather than failing.
- **`"Default"` is a sentinel, not a model ID.** Never send it to a provider; clear or reset the
  session's model selection instead.
- **Early Stop.** Cancelling before the provider registers the prompt can be ignored or strand a
  session. Gate cancellation on the provider's turn-started signal.
- **Work outliving a turn.** Background tasks, subagents, and provider-initiated continuations can
  report after Ahrena's turn settles. Route subagent updates by subagent (not active run), request
  continuations when needed, and report pending background work so idle cleanup does not kill the
  session.
- **Terminal settlement.** Every terminal path (completion, Stop, provider error, process exit) must
  settle open tool calls, subagents, and pending requests.
- **Usage limits.** Classify quota/rate-limit errors as `usage_limit` (with reset time when
  available) rather than generic failures.
- **Symlinked workspaces.** Test symlinked paths (such as macOS `/tmp`); providers that compare
  canonical paths break if cwd handling disagrees.

## Project account policies and billing evidence

`projectProviderRecoveryEnabled` is a default-off Labs gate. An enabled entry in
`projectProviderPolicies` restricts the project's provider instances in its hosting environment.
Disabling Labs preserves the saved entries. The server revalidates the policy before session setup,
history injection, and prompt delivery. Text generation (including titles and commit messages) uses
the same restriction and does not automatically choose another provider while that policy is active.
Model API text generators cannot satisfy this policy's `subscription_only` billing mode.

`ServerProviderUsageLimits.billingEvidence` records flags from an existing authorized usage probe:
Claude's `extra_usage.is_enabled`, or Codex's credit availability and spend-control flags. It does
not expose a monetary balance or read additional credentials. Its `checkedAt` belongs to that probe;
window notifications do not refresh it. Failed probes, including deferred periodic failures, remove
the evidence while retaining the last usage bars. Missing fields remain unknown.

These cached usage observations alone do **not** authorize an automatic fallback.
Codex can consume available credits after included usage is exhausted; auto-reload controls purchases,
not use of an existing balance. Claude Team and seat-based Enterprise can similarly use additional
credits; usage-based Enterprise may have no included allowance at all. See the official
[Codex credits guidance](https://help.openai.com/en/articles/12642688-using-credits-for-flexible-usage-in-chatgpt-personal-plans)
and [Claude Team/Enterprise guidance](https://support.claude.com/en/articles/12005970-manage-usage-credits-for-team-and-seat-based-enterprise-plans).
Do not infer subscription eligibility from a plan label, a percentage below 100, or a zero balance.
A fresh observation also cannot prevent a concurrent account administrator from changing billing.

Recovery uses the existing event transaction and outbox: only an adapter's structured rejection
before prompt delivery can reserve a bounded chain. A terminal failure alone is not evidence that
retrying is safe. The chain keeps its original deadline, visited instances and policy revision across
server restarts. The executor checks the planner and the native session transition policy; dispatch
and delivery revalidate cancellation, account identity and policy. Context exhaustion still requires
explicit handoff. Existing conversations use a compatible native continuation, or a bounded local
history handoff when the project policy explicitly permits portable history. That consent does not
authorize context-limit rotation. The handoff preserves available confirmed history within its budget;
it does not recreate native provider state. Accepted or uncertain effects in the failed request chain
are never replayed automatically.

Claude personal first-party subscriptions can be eligible when fresh SDK account and usage metadata
agree on Pro/Max/Ultra, rate limits are available, and usage credits are explicitly disabled. API,
proxy, business/unknown plans, missing controls and denied usage access fail closed. The registry
preflight binds account and organization, but does not prove the later delivery session: the adapter
reads account, effective settings and usage again on the actual live Query before offering the
prompt, then revalidates policy/Stop. A cold start may replace expired preflight freshness with a
fresh live observation of the same account, within the original chain deadline. See
[Claude's usage-credit controls](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans).
This follows the provider's disabled-credit control; it does not claim to prevent an independent
account owner from later changing billing settings. Claude is currently a recovery destination,
not a source of automatic quota recovery: its pre-prompt usage query exposes utilization and reset
windows, not a rejected status. A structured stream rejection after delivery cannot authorize replay.
Before `offer`, non-delivery is locally known; the missing piece is a supported pre-prompt unavailable
status, not an additional provider receipt for a request that was never sent.

The internal hook and delivery gate cannot be supplied through client RPC or settings. Codex remains
ineligible as a target: available-credit and spend-control observations are not an opt-out from
credit use. Antigravity documents `useG1Credits=false`, but its current ACP integration exposes no
live account/settings read that binds that value to the delivery session. Other adapters remain
unsupported here. Tests substitute external protocol responses; laboratory-only synthetic
eligibility is labeled separately and never proves subscription coverage. Codex's documented `turn/start` shutdown admission rejection (`-32600`,
`data.reason = serverShuttingDown`) is classified as a transient pre-delivery failure, independently
of billing eligibility; see [the app-server protocol](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md).
`usage_limit` also covers rate limits: HTTP 429 alone is not proof of subscription exhaustion, and
rate-limit failures do not authorize rotation. Existing handoff summaries rendered from stored
history are local text transformations, not authorization for another model call.
