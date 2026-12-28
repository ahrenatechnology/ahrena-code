import { assert, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import { ArgosRoundStore, ArgosRoundStoreError } from "../../../argosRounds/ArgosRoundStore.ts";
import { inMemoryRoundStore } from "../../../argosRounds/ArgosRoundStore.testkit.ts";
import * as ArgosRounds from "../../../argosRounds/ArgosRounds.ts";
import type { Finding } from "../../../argosRounds/finding.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as ArgosRoundsHandlers from "./handlers.ts";
import { ArgosRoundsToolkit, ReviewRoundInput } from "./tools.ts";

const agent = (provider: string): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment:rounds"),
  requestNamespace: "rounds",
  issuedAt: 0,
  thread: {
    threadId: ThreadId.make(`thread:${provider}`),
    providerSessionId: "session",
    providerInstanceId: ProviderInstanceId.make(provider),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
});

const linked: McpInvocationContext.McpInvocationScope = {
  ...agent("codex"),
  thread: undefined,
  client: { sessionId: "peer", label: "Ahrena Code", access: "approval-required", linked: true },
};

/** Each caller's thread is live on the provider instance it is named after. */
const layerThreads = Layer.effect(
  ThreadManagement.ThreadManagementService,
  Effect.map(ThreadManagement.ThreadManagementService, (real) =>
    ThreadManagement.ThreadManagementService.of({
      ...real,
      getThreadShell: (threadId) =>
        Effect.succeed({
          ...McpToolAccessTestkit.liveThreadShell(threadId),
          providerInstanceId: ProviderInstanceId.make(threadId.split(":")[1]!),
        }),
    }),
  ),
).pipe(Layer.provide(McpToolkitSupport.makeMcpTestBaseLayer({ name: "argos-rounds-mcp" })));

const branch = { repository: "acme/app", branch: "feat/1" };
const sha = (n: number) => String(n).repeat(40);
const finding: Finding = {
  severity: "blocking",
  file: "src/a.ts",
  line: 3,
  condition: "promises.md 1",
  problem: "a promessa não é aguardada",
  correction: "await it",
};

const layerRounds = (store: ArgosRoundStore["Service"] = inMemoryRoundStore()) =>
  ArgosRounds.layer.pipe(Layer.provide(Layer.succeed(ArgosRoundStore, store)));

const call = (input: ReviewRoundInput, caller = agent("codex")) =>
  Effect.gen(function* () {
    const toolkit = yield* ArgosRoundsToolkit;
    const results = yield* toolkit.handle("ahrena_review_round", input as Schema.Json);
    return (yield* Stream.runCollect(results)).at(-1)!.result;
  }).pipe(
    Effect.provide(
      Layer.merge(
        McpToolAccess.HandlersLayer.layer(ArgosRoundsHandlers.layer).pipe(
          Layer.provide(layerThreads),
        ),
        layerThreads,
      ),
    ),
    Effect.provideService(McpInvocationContext.McpInvocationContext, caller),
  );

const reviewed = Effect.fnUntraced(function* (n: number, provider: string) {
  yield* TestClock.adjust("1 second");
  const head = { ...branch, headSha: sha(n) };
  const grant = yield* call({ action: "claim", ...head }, agent(provider));
  yield* call(
    { action: "publish", ...head, verdict: "request-changes", findings: [finding] },
    agent(provider),
  );
  return grant;
});

it.effect("#704/AC-8 Claude Code, Codex and the workflow spend one budget of three heads", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    const workflowHead = { ...branch, headSha: sha(1), source: "workflow" };
    yield* rounds.claim(workflowHead);
    yield* rounds.publish({ ...workflowHead, verdict: "request-changes", findings: [finding] });
    assert.deepStrictEqual(yield* reviewed(2, "claudeAgent"), { granted: true, round: 2 });
    assert.deepStrictEqual(yield* reviewed(3, "codex"), { granted: true, round: 3 });

    const refused = { granted: false as const, lastHeadSha: sha(3), openFindings: [finding] };
    const fourth = { ...branch, headSha: sha(4) };
    assert.deepStrictEqual(yield* call({ action: "claim", ...fourth }), refused);
    assert.deepStrictEqual(
      yield* call({ action: "publish", ...fourth, verdict: "approve", findings: [] }),
      refused,
    );
    assert.deepStrictEqual(yield* rounds.claim({ ...fourth, source: "workflow" }), refused);

    const status = yield* call({ action: "status", ...branch });
    assert.deepInclude(status, { used: 3, max: 3, heads: [sha(1), sha(2), sha(3)] });
  }).pipe(Effect.provide(layerRounds())),
);

it.effect("#834/AC-3 an agent claiming a head the workflow already judged gets its verdict", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    const workflowHead = { ...branch, headSha: sha(1), source: "workflow" };
    yield* rounds.claim(workflowHead);
    yield* rounds.publish({ ...workflowHead, verdict: "approve", findings: [] });
    assert.deepStrictEqual(yield* call({ action: "claim", ...branch, headSha: sha(1) }), {
      granted: true,
      round: 1,
      reviewed: { verdict: "approve", findings: [] },
    });
    assert.deepInclude(yield* call({ action: "status", ...branch }), { used: 1 });
  }).pipe(Effect.provide(layerRounds())),
);

it("#834/AC-3 the tool tells agents to judge again a `comment` verdict whose question was answered", () => {
  assert.include(
    ArgosRoundsToolkit.tools.ahrena_review_round.description,
    "`reviewed` is judged: publish it on the PR, nothing more, unless it is a `comment` whose question got answered: then review again.",
  );
});

it.effect("#704/AC-8 the round is recorded under the caller's provider, not one it names", () =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    yield* reviewed(1, "claudeAgent");
    assert.strictEqual((yield* rounds.status(branch)).lastVerdict?.source, "claudeAgent");
  }).pipe(Effect.provide(layerRounds())),
);

it.effect("#704/AC-8 a caller releases its own claim, and no other caller's", () =>
  Effect.gen(function* () {
    yield* reviewed(1, "codex");
    yield* reviewed(2, "codex");
    const third = { ...branch, headSha: sha(3) };
    const fourth = { action: "claim", ...branch, headSha: sha(4) } as const;
    yield* call({ action: "claim", ...third }, agent("claudeAgent"));
    yield* call({ action: "release", ...third }, agent("codex"));
    assert.deepInclude(yield* call(fourth), { granted: false });
    assert.deepInclude(yield* call({ action: "release", ...third }, agent("claudeAgent")), {
      used: 2,
    });
    assert.deepStrictEqual(yield* call(fourth), { granted: true, round: 3 });
  }).pipe(Effect.provide(layerRounds())),
);

it("#704/AC-8 no agent tool resets the budget", () => {
  assert.deepStrictEqual(Object.keys(ArgosRoundsToolkit.tools), ["ahrena_review_round"]);
  const decode = Schema.decodeUnknownSync(ReviewRoundInput);
  assert.throws(() => decode({ action: "reset", ...branch }));
  const publish = {
    action: "publish",
    ...branch,
    headSha: sha(1),
    verdict: "approve",
    findings: [finding],
  } as const;
  assert.deepStrictEqual(decode(publish), publish);
  assert.throws(() => decode({ action: "claim", repository: "app", branch: "feat/1" }));
});

it.effect.each([
  ["a claim without a head", { action: "claim", ...branch }],
  ["a publish without a verdict", { action: "publish", ...branch, headSha: sha(1) }],
] as const)("#704/AC-8 %s is refused and spends nothing", ([, input]) =>
  Effect.gen(function* () {
    const rounds = yield* ArgosRounds.ArgosRounds;
    assert.deepInclude(yield* call(input), { code: "invalid_request" });
    assert.strictEqual((yield* rounds.status(branch)).used, 0);
  }).pipe(Effect.provide(layerRounds())),
);

it.effect("#704/AC-8 a link below full access may read the budget but not spend it", () =>
  Effect.gen(function* () {
    const claim = { action: "claim", ...branch, headSha: sha(1) } as const;
    assert.deepInclude(yield* call(claim, linked), { code: "capability_denied" });
    assert.deepInclude(yield* call({ action: "status", ...branch }, linked), { used: 0 });
  }).pipe(Effect.provide(layerRounds())),
);

it.effect("#704/AC-8 a store failure reaches the agent without the store's text", () =>
  Effect.gen(function* () {
    const failure = yield* call({ action: "status", ...branch });
    assert.deepInclude(failure, { code: "orchestration_error" });
    assert.match(JSON.stringify(failure), /correlation id \w+/);
    assert.notInclude(JSON.stringify(failure), "canary");
  }).pipe(
    Effect.provide(
      layerRounds({
        ...inMemoryRoundStore(),
        load: () =>
          Effect.fail(new ArgosRoundStoreError({ operation: "load", cause: "canary /var/db" })),
      }),
    ),
  ),
);
