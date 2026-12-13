import { CommandId, type ProviderInstanceId, type RunId, type ThreadId } from "@t3tools/contracts";
import {
  isRecoveryEligibilityCurrent,
  type ProviderRecoveryEligibility,
} from "@t3tools/provider-core/server/driver";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";
import { ProviderSwitchServiceV2 } from "./ProviderSwitchService.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";
import {
  decideProjectProviderRecovery,
  type ProjectProviderRecoveryInput,
} from "./ProjectProviderRecoveryPolicy.ts";
import { restartContinuationBlocked, restartStopRequested } from "./RestartContinuation.ts";

export class ProjectProviderRecoveryError extends Schema.TaggedError<ProjectProviderRecoveryError>()(
  "ProjectProviderRecoveryError",
  { cause: Schema.Defect() },
) {}

export class ProjectProviderRecoveryService extends Context.Service<
  ProjectProviderRecoveryService,
  {
    readonly evaluate: (input: {
      readonly threadId: ThreadId;
      readonly sourceRunId: RunId;
    }) => Effect.Effect<void, ProjectProviderRecoveryError>;
  }
>()("ahrena-code/orchestration-v2/ProjectProviderRecoveryService") {}

export const layer = Layer.effect(
  ProjectProviderRecoveryService,
  Effect.gen(function* () {
    const projections = yield* ProjectionStoreV2;
    const threads = yield* ThreadManagementService;
    const settingsService = yield* ServerSettingsService;
    const identity = yield* Effect.serviceOption(ServerEnvironmentIdentity);
    const registry = yield* ProviderInstanceRegistry;
    const projects = yield* ProjectService;
    const providerSwitch = yield* ProviderSwitchServiceV2;

    return {
      evaluate: Effect.fn("ProjectProviderRecoveryService.evaluate")(
        function* (input) {
          const projection = yield* projections.getThreadProjection(input.threadId);
          const source = projection.runs.find((run) => run.id === input.sourceRunId);
          const recovery = source?.providerRecovery;
          // Completion receipts and the persisted status make an outbox replay a no-op.
          if (source === undefined || recovery?.status !== "pending") return;
          const candidateRejections: Array<{ instanceId: ProviderInstanceId; reason: string }> = [];
          const block = (reason: string) =>
            threads.dispatch({
              type: "provider-recovery.block",
              commandId: CommandId.make(`command:provider-recovery:block:${source.id}`),
              threadId: input.threadId,
              sourceRunId: source.id,
              reason,
              candidateRejections,
            });
          const settings = yield* settingsService.getSettings;
          if (Option.isNone(identity)) {
            yield* block("scope_identity_unavailable");
            return;
          }
          const environmentId = yield* identity.value.getEnvironmentId;
          const nowMs = yield* Clock.currentTimeMillis;
          const policy = settings.projectProviderPolicies[projection.thread.projectId] ?? null;
          if (
            recovery.environmentId !== environmentId ||
            recovery.projectId !== projection.thread.projectId
          ) {
            yield* block("scope_changed");
            return;
          }
          if (recovery.failure.reason === "rate_limit") {
            // A throttled/shared bucket is neither subscription exhaustion nor permission to rotate.
            yield* block("rate_limit");
            return;
          }
          if (
            yield* restartStopRequested(projections.getThreadRecords, projection.thread, source)
          ) {
            yield* block("cancelled");
            return;
          }
          if (restartContinuationBlocked(projection, source, DateTime.makeUnsafe(nowMs), true)) {
            yield* block("permission_or_thread_blocked");
            return;
          }
          const base: Omit<ProjectProviderRecoveryInput, "candidates"> = {
            environmentId,
            projectId: projection.thread.projectId,
            policy:
              policy === null
                ? null
                : { ...policy, maxSwitches: Math.min(policy.maxSwitches, recovery.maxSwitches) },
            labsEnabled: settings.projectProviderRecoveryEnabled,
            reason: recovery.failure.reason,
            nowMs,
            recovery: {
              policyRevision: recovery.policyRevision,
              sourceInstanceId: source.providerInstanceId,
              sourceQuotaBucket: recovery.failure.quotaBucket,
              visitedInstanceIds: recovery.visitedInstanceIds,
              switchCount: recovery.switchCount,
              deadlineAtMs: recovery.deadlineAtMs,
              stopReason: "none",
              sourceStopped: source.status === "failed",
              delivery: recovery.failure.delivery,
            },
          };
          const initial = decideProjectProviderRecovery({ ...base, candidates: [] });
          if (
            initial.type === "disabled" ||
            (initial.type === "blocked" && initial.reason !== "no_eligible_target")
          ) {
            yield* block(initial.type === "disabled" ? "disabled" : initial.reason);
            return;
          }
          const project = yield* projects.getById(projection.thread.projectId);
          if (Option.isNone(project)) {
            yield* block("project_unavailable");
            return;
          }
          const cwd = projection.thread.worktreePath ?? project.value.workspaceRoot;
          const root = projection.runs.find((run) => run.id === recovery.rootRunId);
          // Fresh delivery needs no transfer. Portable history requires a separate policy opt-in.
          const fresh =
            root?.ordinal === 1 &&
            projection.thread.forkedFrom === null &&
            projection.runs.every(
              (run) =>
                run.providerRecovery?.rootRunId === recovery.rootRunId &&
                run.providerRecovery.failure.delivery === "not_sent" &&
                run.output === undefined &&
                run.contextHandoffId === null,
            );
          const candidates: Array<ProjectProviderRecoveryInput["candidates"][number]> = [];
          const evidenceByInstance = new Map<
            ProviderInstanceId,
            Extract<ProviderRecoveryEligibility, { status: "confirmed" }>
          >();
          for (const selection of policy?.targets ?? []) {
            if ((yield* Clock.currentTimeMillis) >= recovery.deadlineAtMs) break;
            if (
              selection.instanceId === source.providerInstanceId ||
              recovery.visitedInstanceIds.includes(selection.instanceId)
            )
              continue;
            const reject = (reason: string) =>
              candidateRejections.push({ instanceId: selection.instanceId, reason });
            const instance = yield* registry.getInstance(selection.instanceId);
            if (instance === undefined || !instance.enabled) {
              reject("provider_unavailable");
              continue;
            }
            const snapshot = yield* (
              instance.snapshotForCwd === undefined
                ? instance.snapshot.getSnapshot
                : instance.snapshotForCwd(cwd).pipe(
                    Effect.map((snapshot) => ({
                      ...snapshot,
                      models: snapshot.workspaceModels ?? snapshot.models,
                    })),
                  )
            ).pipe(
              Effect.timeout(
                Math.max(
                  1,
                  Math.min(5_000, recovery.deadlineAtMs - (yield* Clock.currentTimeMillis)),
                ),
              ),
              Effect.option,
            );
            if (
              Option.isNone(snapshot) ||
              !snapshot.value.enabled ||
              !snapshot.value.models.some((model) => model.slug === selection.model)
            ) {
              reject("model_unavailable");
              continue;
            }
            if (instance.verifyRecoveryEligibility === undefined) {
              reject("subscription_only_unverified");
              continue;
            }
            const evidence = yield* instance.verifyRecoveryEligibility({ selection, cwd }).pipe(
              Effect.timeout(
                Math.max(
                  1,
                  Math.min(5_000, recovery.deadlineAtMs - (yield* Clock.currentTimeMillis)),
                ),
              ),
              Effect.orElseSucceed(() => ({
                status: "unavailable" as const,
                reason: "eligibility_check_failed",
              })),
            );
            if (
              yield* restartStopRequested(projections.getThreadRecords, projection.thread, source)
            ) {
              yield* block("cancelled");
              return;
            }
            const checkedAt = yield* Clock.currentTimeMillis;
            const evidenceRejection =
              evidence.status === "confirmed"
                ? "eligibility_expired_or_mismatched"
                : evidence.reason;
            if (!isRecoveryEligibilityCurrent(evidence, selection, checkedAt)) {
              reject(evidenceRejection);
              continue;
            }
            const transition = fresh
              ? { type: "restart_and_resume" as const }
              : (yield* providerSwitch.plan({ projection, targetModelSelection: selection }))
                  .transition;
            if (
              transition.type !== "restart_and_resume" &&
              !(transition.type === "create_with_handoff" && policy?.allowPortableHistory === true)
            ) {
              reject("explicit_context_handoff_required");
              continue;
            }
            if (
              recovery.failure.reason === "subscription_quota" &&
              (!recovery.failure.quotaBucket ||
                recovery.failure.quotaBucket === evidence.quotaBucket)
            ) {
              reject("shared_or_unknown_quota_bucket");
              continue;
            }
            evidenceByInstance.set(selection.instanceId, evidence);
            candidates.push({
              selection,
              subscriptionEligibility: "confirmed",
              quotaBucket: evidence.quotaBucket,
              // A fresh first prompt has no accepted context to transfer. Dispatch uses its separate fresh guard.
              transition,
              handoffAuthorized: policy?.allowPortableHistory === true,
              availableAfterMs: checkedAt,
            });
          }
          if (
            yield* restartStopRequested(projections.getThreadRecords, projection.thread, source)
          ) {
            yield* block("cancelled");
            return;
          }
          const dispatchAt = yield* Clock.currentTimeMillis;
          const decision = decideProjectProviderRecovery({
            ...base,
            nowMs: dispatchAt,
            candidates,
          });
          if (decision.type !== "switch") {
            yield* block(decision.type === "disabled" ? "disabled" : decision.reason);
            return;
          }
          const evidence = evidenceByInstance.get(decision.selection.instanceId);
          if (
            evidence === undefined ||
            !isRecoveryEligibilityCurrent(evidence, decision.selection, dispatchAt) ||
            !candidates.some((candidate) =>
              modelSelectionsEqual(candidate.selection, decision.selection),
            )
          ) {
            yield* block("eligibility_expired_or_mismatched");
            return;
          }
          // The internal handler re-reads policy and Stop under the thread dispatch lock. The
          // provider-turn effect verifies the adapter guarantee again immediately before sending.
          yield* threads.dispatch({
            type: "provider-recovery.dispatch",
            commandId: CommandId.make(`command:provider-recovery:dispatch:${source.id}`),
            threadId: input.threadId,
            sourceRunId: source.id,
            modelSelection: decision.selection,
            eligibilityCheckedAtMs: dispatchAt,
            eligibilityExpiresAtMs: evidence.expiresAtMs,
            quotaBucket: evidence.quotaBucket,
            accountId: evidence.accountId,
            transition: fresh
              ? "fresh"
              : decision.transition.type === "create_with_handoff"
                ? "create_with_handoff"
                : "restart_and_resume",
            candidateRejections,
          });
        },
        Effect.mapError((cause) => new ProjectProviderRecoveryError({ cause })),
      ),
    } satisfies ProjectProviderRecoveryService["Service"];
  }),
);
