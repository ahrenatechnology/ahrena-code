import { expect, it, vi } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadProjection,
  type Project,
} from "@t3tools/contracts";
import type {
  ProviderInstance,
  ProviderRecoveryEligibility,
} from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { ProviderSwitchServiceV2 } from "./ProviderSwitchService.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";
import * as Recovery from "./ProjectProviderRecoveryService.ts";

const environmentId = EnvironmentId.make("recovery-environment");
const projectId = ProjectId.make("recovery-project");
const threadId = ThreadId.make("recovery-thread");
const sourceRunId = RunId.make("recovery-source");
const sourceId = ProviderInstanceId.make("source");
const firstId = ProviderInstanceId.make("first");
const secondId = ProviderInstanceId.make("second");
const selection = (instanceId: ProviderInstanceId) => ({ instanceId, model: "fixture-model" });

function fixture(allowPortableHistory = false) {
  const projection = {
    thread: {
      id: threadId,
      projectId,
      archivedAt: null,
      deletedAt: null,
      settledOverride: null,
      snoozedUntil: null,
      worktreePath: "/fixture/checkout",
      forkedFrom: null,
      lineage: { relationshipToParent: "root", parentThreadId: null },
    },
    runs: [
      {
        id: sourceRunId,
        ordinal: 1,
        status: "failed",
        providerInstanceId: sourceId,
        providerThreadId: null,
        activeAttemptId: null,
        contextHandoffId: null,
        providerRecovery: {
          rootRunId: sourceRunId,
          environmentId,
          projectId,
          maxSwitches: 2,
          policyRevision: 1,
          switchCount: 0,
          visitedInstanceIds: [],
          deadlineAtMs: 60_000,
          status: "pending",
          failure: {
            reason: "transient_failure",
            delivery: "not_sent",
            quotaBucket: "source-bucket",
          },
        },
      },
    ],
    providerTurns: [],
    providerThreads: [],
    runtimeRequests: [],
    turnItems: [],
  } as unknown as OrchestrationV2ThreadProjection;
  const calls: OrchestrationV2ServerCommand[] = [];
  const verify = vi.fn(
    ({
      selection: target,
    }: Parameters<NonNullable<ProviderInstance["verifyRecoveryEligibility"]>>[0]) =>
      Effect.succeed<ProviderRecoveryEligibility>({
        status: "confirmed",
        source: "synthetic_fixture",
        ...target,
        billingMode: "subscription_only",
        accountId: target.instanceId,
        quotaBucket: `${target.instanceId}-bucket`,
        expiresAtMs: 60_000,
      }),
  );
  const instance = (instanceId: ProviderInstanceId): ProviderInstance =>
    ({
      instanceId,
      enabled: true,
      driverKind: ProviderDriverKind.make("fixture"),
      continuationIdentity: {
        driverKind: ProviderDriverKind.make("fixture"),
        continuationKey: instanceId,
      },
      snapshot: {
        getSnapshot: Effect.succeed({ enabled: true, models: [{ slug: "fixture-model" }] }),
      },
      verifyRecoveryEligibility: verify,
    }) as unknown as ProviderInstance;
  const instances = new Map([sourceId, firstId, secondId].map((id) => [id, instance(id)]));
  let stopRequested = false;
  const plan = vi.fn(() =>
    Effect.succeed({ transition: { type: "create_with_handoff" } } as never),
  );
  const dependencies = Layer.mergeAll(
    Layer.mock(ProviderSwitchServiceV2)({
      plan,
    }),
    Layer.mock(ProjectionStoreV2)({
      getThreadProjection: () => Effect.succeed(projection),
      getThreadRecords: () =>
        Effect.succeed({
          ...projection,
          turnItems: stopRequested ? [{ type: "run_interrupt_request", runId: sourceRunId }] : [],
        } as never),
    }),
    Layer.mock(ThreadManagementService)({
      dispatch: (command) =>
        Effect.sync(() => {
          calls.push(command);
          // Emulate only the durable handler's disposition; handler atomicity has its integration tests.
          if (
            command.type === "provider-recovery.dispatch" ||
            command.type === "provider-recovery.block"
          ) {
            Object.assign(projection.runs[0]!.providerRecovery!, {
              status: command.type === "provider-recovery.dispatch" ? "dispatched" : "blocked",
            });
          }
          return {} as never;
        }),
    }),
    ServerSettings.layerTest({
      projectProviderRecoveryEnabled: true,
      projectProviderPolicies: {
        [projectId]: {
          environmentId,
          projectId,
          enabled: true,
          allowPortableHistory,
          revision: 1,
          targets: [selection(sourceId), selection(firstId), selection(secondId)],
          triggers: ["transient_failure", "subscription_quota"],
          maxSwitches: 2,
          billingMode: "subscription_only",
        },
      },
    }),
    Layer.mock(ServerEnvironmentIdentity)({ getEnvironmentId: Effect.succeed(environmentId) }),
    Layer.mock(ProviderInstanceRegistry)({
      getInstance: (id) => Effect.sync(() => instances.get(id)),
    }),
    Layer.mock(ProjectService)({
      getById: () => Effect.succeedSome({ workspaceRoot: "/fixture/project" } as Project),
    }),
  );
  return {
    projection,
    plan,
    calls,
    verify,
    instances,
    stop: () => {
      stopRequested = true;
    },
    layer: Recovery.layer.pipe(Layer.provide(dependencies)),
  };
}

it.effect(
  "dispatches the first permitted candidate with the original checkout and does not replay a persisted disposition",
  () => {
    const f = fixture();
    return Effect.gen(function* () {
      const recovery = yield* Recovery.ProjectProviderRecoveryService;
      yield* recovery.evaluate({ threadId, sourceRunId });
      yield* recovery.evaluate({ threadId, sourceRunId });
      expect(f.calls).toHaveLength(1);
      expect(f.calls[0]).toMatchObject({
        type: "provider-recovery.dispatch",
        sourceRunId,
        modelSelection: selection(firstId),
        transition: "fresh",
      });
      expect(f.verify.mock.calls.every(([input]) => input.cwd === "/fixture/checkout")).toBe(true);
    }).pipe(Effect.provide(f.layer));
  },
);

it.effect("skips a candidate without a subscription guarantee and records its rejection", () => {
  const f = fixture();
  const { verifyRecoveryEligibility: _hook, ...withoutHook } = f.instances.get(firstId)!;
  f.instances.set(firstId, withoutHook);
  return Effect.gen(function* () {
    yield* (yield* Recovery.ProjectProviderRecoveryService).evaluate({ threadId, sourceRunId });
    expect(f.calls[0]).toMatchObject({
      type: "provider-recovery.dispatch",
      modelSelection: selection(secondId),
      candidateRejections: [{ instanceId: firstId, reason: "subscription_only_unverified" }],
    });
  }).pipe(Effect.provide(f.layer));
});

it.effect.each([
  [
    "environment isolation",
    (f: ReturnType<typeof fixture>) =>
      Object.assign(f.projection.runs[0]!.providerRecovery!, {
        environmentId: EnvironmentId.make("other"),
      }),
    "scope_changed",
  ],
  [
    "rate limit remains distinct from quota",
    (f: ReturnType<typeof fixture>) =>
      Object.assign(f.projection.runs[0]!.providerRecovery!.failure, { reason: "rate_limit" }),
    "rate_limit",
  ],
  ["Stop barrier", (f: ReturnType<typeof fixture>) => f.stop(), "cancelled"],
  [
    "uncertain delivery",
    (f: ReturnType<typeof fixture>) =>
      Object.assign(f.projection.runs[0]!.providerRecovery!.failure, { delivery: "uncertain" }),
    "delivery_uncertain",
  ],
  [
    "fixed attempt budget",
    (f: ReturnType<typeof fixture>) =>
      Object.assign(f.projection.runs[0]!.providerRecovery!, { switchCount: 2 }),
    "budget_exhausted",
  ],
] as const)("blocks %s without consulting another account", ([_name, change, reason]) => {
  const f = fixture();
  change(f);
  return Effect.gen(function* () {
    yield* (yield* Recovery.ProjectProviderRecoveryService).evaluate({ threadId, sourceRunId });
    expect(f.calls[0]).toMatchObject({ type: "provider-recovery.block", reason });
    expect(f.verify).not.toHaveBeenCalled();
  }).pipe(Effect.provide(f.layer));
});

it.effect("does not drop accepted history to make a cross-account retry possible", () => {
  const f = fixture();
  Object.assign(f.projection.runs[0]!, { ordinal: 2 });
  return Effect.gen(function* () {
    yield* (yield* Recovery.ProjectProviderRecoveryService).evaluate({ threadId, sourceRunId });
    expect(f.calls[0]).toMatchObject({
      type: "provider-recovery.block",
      reason: "no_eligible_target",
      candidateRejections: [
        { instanceId: firstId, reason: "explicit_context_handoff_required" },
        { instanceId: secondId, reason: "explicit_context_handoff_required" },
      ],
    });
  }).pipe(Effect.provide(f.layer));
});

it.effect(
  "refuses expired adapter evidence and a quota bucket shared with the failed account",
  () => {
    const f = fixture();
    Object.assign(f.projection.runs[0]!.providerRecovery!.failure, {
      reason: "subscription_quota",
    });
    f.verify.mockImplementation(({ selection: target }) =>
      Effect.succeed<ProviderRecoveryEligibility>({
        status: "confirmed",
        source: "synthetic_fixture",
        ...target,
        billingMode: "subscription_only",
        accountId: target.instanceId,
        quotaBucket: "source-bucket",
        expiresAtMs: target.instanceId === firstId ? -1 : 60_000,
      }),
    );
    return Effect.gen(function* () {
      yield* (yield* Recovery.ProjectProviderRecoveryService).evaluate({ threadId, sourceRunId });
      expect(f.calls[0]).toMatchObject({
        type: "provider-recovery.block",
        reason: "no_eligible_target",
        candidateRejections: [
          { instanceId: firstId, reason: "eligibility_expired_or_mismatched" },
          { instanceId: secondId, reason: "shared_or_unknown_quota_bucket" },
        ],
      });
    }).pipe(Effect.provide(f.layer));
  },
);

it.effect("checks models in the actual catalog before consulting billing eligibility", () => {
  const f = fixture();
  for (const id of [firstId, secondId]) {
    f.instances.set(id, {
      ...f.instances.get(id)!,
      snapshot: {
        ...f.instances.get(id)!.snapshot,
        getSnapshot: Effect.succeed({ enabled: true, models: [] } as never),
      },
    });
  }
  return Effect.gen(function* () {
    yield* (yield* Recovery.ProjectProviderRecoveryService).evaluate({ threadId, sourceRunId });
    expect(f.calls[0]).toMatchObject({
      type: "provider-recovery.block",
      reason: "no_eligible_target",
    });
    expect(f.verify).not.toHaveBeenCalled();
  }).pipe(Effect.provide(f.layer));
});

it.effect("uses the existing provider switch planner for accepted native history", () => {
  const f = fixture();
  Object.assign(f.projection.runs[0]!, { ordinal: 2 });
  f.plan.mockReturnValue(Effect.succeed({ transition: { type: "restart_and_resume" } } as never));
  return Effect.gen(function* () {
    yield* (yield* Recovery.ProjectProviderRecoveryService).evaluate({ threadId, sourceRunId });
    expect(f.plan).toHaveBeenCalledWith({
      projection: f.projection,
      targetModelSelection: selection(firstId),
    });
    expect(f.calls[0]).toMatchObject({
      type: "provider-recovery.dispatch",
      transition: "restart_and_resume",
    });
  }).pipe(Effect.provide(f.layer));
});

it.effect("discards eligibility when Stop arrives during an adapter probe", () => {
  const f = fixture();
  const verify = f.verify.getMockImplementation()!;
  f.verify.mockImplementation((input) =>
    Effect.sync(() => f.stop()).pipe(Effect.andThen(verify(input))),
  );
  return Effect.gen(function* () {
    yield* (yield* Recovery.ProjectProviderRecoveryService).evaluate({ threadId, sourceRunId });
    expect(f.calls[0]).toMatchObject({ type: "provider-recovery.block", reason: "cancelled" });
  }).pipe(Effect.provide(f.layer));
});

it.effect("bounds an unresponsive eligibility probe by the original chain deadline", () =>
  Effect.gen(function* () {
    const f = fixture();
    const entered = yield* Deferred.make<void>();
    Object.assign(f.projection.runs[0]!.providerRecovery!, { deadlineAtMs: 100 });
    f.verify.mockImplementation(() =>
      Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
    );
    const recovery = Recovery.ProjectProviderRecoveryService.use((service) =>
      service.evaluate({ threadId, sourceRunId }),
    ).pipe(Effect.provide(f.layer));
    const fiber = yield* recovery.pipe(Effect.forkChild);
    yield* Deferred.await(entered);
    yield* TestClock.adjust(101);
    yield* Fiber.join(fiber);
    expect(f.calls[0]).toMatchObject({
      type: "provider-recovery.block",
      reason: "budget_exhausted",
    });
    expect(f.verify).toHaveBeenCalledTimes(1);
  }),
);

it.effect.each([false, true])("requires explicit portable history permission: %s", (allowed) => {
  const f = fixture(allowed);
  Object.assign(f.projection.runs[0]!, { ordinal: 2 });
  return Effect.gen(function* () {
    yield* (yield* Recovery.ProjectProviderRecoveryService).evaluate({ threadId, sourceRunId });
    expect(f.calls[0]).toMatchObject(
      allowed
        ? { type: "provider-recovery.dispatch", transition: "create_with_handoff" }
        : { type: "provider-recovery.block", reason: "no_eligible_target" },
    );
  }).pipe(Effect.provide(f.layer));
});
