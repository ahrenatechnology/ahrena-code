import {
  ATHENA_FRAMEWORK_AGENT,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  IssueClosedError,
  IssueModelRequiredError,
  IssueOperationError,
  IssueTooLongError,
  IssueTrackerKind,
  IssueUnmappedRepositoryError,
  MessageId,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  StartDevelopmentFailedError,
  ThreadId,
  threadIssueKeyOf,
  type ModelSelection,
  type OrchestrationV2CreationSource,
  type ProjectId,
  type ServerProvider,
  type StartDevelopmentFailureReason,
  type StartDevelopmentRpcError,
  type StartDevelopmentStage,
  type ThreadIssueKey,
} from "@t3tools/contracts";
import { expandAssistantCitationsForProvider } from "@t3tools/shared/assistantCitations";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { providerOptionDescriptors, withoutAgentModePicks } from "../mcp/delegatedTaskModes.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as IssueLinkedSessions from "./IssueLinkedSessions.ts";
import * as IssueService from "./IssueService.ts";
import {
  composeFirstMessage,
  decideStart,
  linkedSessionState,
  resolveModelSelection,
} from "./startDevelopment.ts";

export type StartDevelopmentError = StartDevelopmentRpcError;

export interface StartDevelopmentInput extends ThreadIssueKey {
  readonly modelSelection: ModelSelection | null;
  readonly creationSource: OrchestrationV2CreationSource;
}

export interface StartDevelopmentResult {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  /** False when an active session already existed and was returned instead. */
  readonly started: boolean;
}

export class IssueStartDevelopment extends Context.Service<
  IssueStartDevelopment,
  {
    readonly startDevelopment: (
      input: StartDevelopmentInput,
    ) => Effect.Effect<StartDevelopmentResult, StartDevelopmentError>;
  }
>()("ahrena-code/issue/IssueStartDevelopment") {}

const lower = (value: string) => value.trim().toLowerCase();

// Asks before acting, which the user's default mode may not. It is not a guarantee: the adapters decide
// what a session is asked. On Claude this mode alone puts creating or merging a pull request, directly
// or through `tool_call`, to a person, whatever launch arguments raise (claudePullRequestGate).
const STARTED_THREAD_MODE = {
  runtimeMode: "approval-required",
  interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
} as const;

const isInstanceDisabled = Schema.is(
  ThreadManagement.ThreadManagementProviderInstanceDisabledError,
);
const isLaunchError = Schema.is(ThreadLaunchService.ThreadLaunchError);

const causeTag = (cause: unknown): string =>
  typeof cause === "object" && cause !== null && "_tag" in cause ? String(cause._tag) : "unknown";

// The one cause a person can act on. Only linking cannot raise it; launch and the first send can.
const reasonOf = (cause: unknown): StartDevelopmentFailureReason =>
  isInstanceDisabled(cause) ? "provider-disabled" : "failed";

// A closed literal of the launch service; the rest of the cause stays in that service's trace span.
const launchOperationOf = (cause: unknown): string =>
  isLaunchError(cause) ? cause.operation : "none";

const withoutAgentModes = (
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection => {
  if (selection.options === undefined) return selection;
  const options = withoutAgentModePicks(
    selection.options,
    providerOptionDescriptors(
      providers.find((provider) => provider.instanceId === selection.instanceId),
    ),
  );
  return { ...selection, options: options ?? [] };
};

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const issues = yield* IssueService.IssueService;
  const linkedSessions = yield* IssueLinkedSessions.IssueLinkedSessions;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;

  // A start reads the sessions, then writes one; two starts of one issue must not both read none.
  const locks = new Map<string, { readonly semaphore: Semaphore.Semaphore; holders: number }>();
  const withIssueLock = <A, E, R>(lockKey: string, effect: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const entry = locks.get(lockKey) ?? { semaphore: Semaphore.makeUnsafe(1), holders: 0 };
        entry.holders += 1;
        locks.set(lockKey, entry);
        return entry;
      }),
      (entry) => entry.semaphore.withPermits(1)(effect),
      (entry) =>
        Effect.sync(() => {
          entry.holders -= 1;
          if (entry.holders === 0) locks.delete(lockKey);
        }),
    );

  const startDevelopment: IssueStartDevelopment["Service"]["startDevelopment"] = Effect.fn(
    "IssueStartDevelopment.startDevelopment",
  )(function* (input) {
    const issueKey = {
      tracker: input.tracker,
      host: input.host,
      scope: input.scope,
      key: input.key,
    };
    return yield* withIssueLock(
      threadIssueKeyOf(issueKey),
      Effect.gen(function* () {
        const shells = yield* projects.listShells().pipe(
          Effect.mapError(
            (cause) =>
              new IssueOperationError({
                operation: "startDevelopment",
                detail: "The project list could not be read.",
                cause,
              }),
          ),
        );
        // git-host bindings only; same ordering rule as resolveUrl
        const project = IssueService.preferProject(
          shells.filter((shell) =>
            sourceControlDefinitions
              .issueBindings(shell.repositoryIdentity)
              .some(
                (binding) =>
                  IssueTrackerKind.make(binding.tracker) === input.tracker &&
                  lower(binding.host) === lower(input.host) &&
                  lower(binding.scope) === lower(input.scope),
              ),
          ),
          undefined,
          (shell) => shell.id,
        );
        if (project === undefined) return yield* new IssueUnmappedRepositoryError(issueKey);

        const issue = yield* issues.detail({ ...issueKey, projectId: project.id, refresh: true });
        const sessions = (yield* linkedSessions.list(issueKey)).filter(
          (session) => session.archivedAt === null,
        );
        const decision = decideStart({
          issueState: issue.state.category,
          linkedSessions: sessions.map((session) => ({
            threadId: session.threadId,
            state: linkedSessionState(session),
            updatedAt: session.updatedAt,
          })),
        });
        if (decision._tag === "Refused") return yield* new IssueClosedError(issueKey);
        if (decision._tag === "Reuse") {
          const existing = sessions.find((session) => session.threadId === decision.threadId);
          return {
            threadId: ThreadId.make(decision.threadId),
            projectId: existing?.projectId ?? project.id,
            started: false,
          };
        }

        const model = resolveModelSelection({
          given: input.modelSelection,
          projectDefault: project.defaultModelSelection,
        });
        if (model._tag === "Refused") return yield* new IssueModelRequiredError(issueKey);

        // Measured as the orchestrator measures a message, before anything exists: a send it would
        // refuse must not leave a thread behind.
        const firstMessage = composeFirstMessage({
          title: issue.title,
          body: issue.body,
          url: issue.url,
        });
        if (
          expandAssistantCitationsForProvider(firstMessage).length >
          PROVIDER_SEND_TURN_MAX_INPUT_CHARS
        ) {
          return yield* new IssueTooLongError(issueKey);
        }

        const commandId = CommandId.make(`server:start-development:${yield* randomUuidV4}`);
        // The log holds the cause's tag and the launch operation beside the id the caller is given; the
        // cause itself stays in the failing service's trace span. The caller gets neither it nor its text.
        const stageFailed =
          (stage: StartDevelopmentStage) =>
          <A, E, R>(effect: Effect.Effect<A, E, R>) =>
            effect.pipe(
              Effect.tapError((cause) =>
                Effect.logWarning("issues.startDevelopment failed", {
                  stage,
                  correlationId: commandId,
                  causeTag: causeTag(cause),
                  operation: launchOperationOf(cause),
                  reason: reasonOf(cause),
                  tracker: issueKey.tracker,
                  host: issueKey.host,
                  scope: issueKey.scope,
                  key: issueKey.key,
                }),
              ),
              Effect.mapError(
                (cause) =>
                  new StartDevelopmentFailedError({
                    ...issueKey,
                    stage,
                    reason: reasonOf(cause),
                    correlationId: commandId,
                  }),
              ),
            );
        // Best effort: the failure the caller gets is the stage's, so a failed cleanup step, a defect
        // included, is only logged.
        const logCleanupFailure = (message: string, threadId: ThreadId) =>
          Effect.catchCause((cause) =>
            Effect.logWarning(message, {
              threadId,
              correlationId: commandId,
              causeTag: causeTag(Cause.squash(cause)),
              tracker: issueKey.tracker,
              host: issueKey.host,
              scope: issueKey.scope,
              key: issueKey.key,
            }),
          );
        // The delete is what guarantees nothing stays linked: the linked-sessions read skips deleted
        // threads. It is not `onlyIfUnused`, because a failed send may already have stored the message.
        const removeAfterFailure = (threadId: ThreadId) =>
          threadIssues.unlink({ threadId, key: issueKey }).pipe(
            logCleanupFailure("issues.startDevelopment thread could not be unlinked", threadId),
            Effect.andThen(
              threads
                .dispatch({
                  type: "thread.delete",
                  commandId: CommandId.make(`${commandId}:delete-thread:${threadId}`),
                  threadId,
                })
                .pipe(
                  logCleanupFailure(
                    "issues.startDevelopment thread could not be deleted",
                    threadId,
                  ),
                ),
            ),
          );
        // The thread asks before acting, so it does not start in an agent's own session mode, which an
        // adapter applies without checking it against approval-required. The project's default is not edited.
        const launchSelection = withoutAgentModes(
          model.selection,
          yield* providerRegistry.getProviders,
        );
        const launched = yield* threadLaunch
          .launch({
            commandId,
            projectId: project.id,
            title: `${issue.displayKey} ${issue.title}`,
            titleRenamed: true,
            agentSelection: ATHENA_FRAMEWORK_AGENT,
            modelSelection: launchSelection,
            ...STARTED_THREAD_MODE,
            workspaceStrategy: { type: "root" },
            createdBy: "user",
            creationSource: input.creationSource,
          })
          .pipe(stageFailed("launch"));

        yield* threadIssues
          .link({
            threadId: launched.threadId,
            ref: { ...issueKey, projectId: project.id },
            url: issue.url,
            displayKey: issue.displayKey,
            title: issue.title,
            source: "manual",
          })
          .pipe(
            Effect.onError(() => removeAfterFailure(launched.threadId)),
            stageFailed("link"),
          );

        // The first message goes last: a thread that could not be linked never receives it.
        const messageId = MessageId.make(`server:start-development:${yield* randomUuidV4}`);
        yield* threads
          .sendToThread({
            projectId: project.id,
            commandId: CommandId.make(`server:start-development:${yield* randomUuidV4}`),
            threadId: launched.threadId,
            messageId,
            text: firstMessage,
            attachments: [],
            mode: "queue",
            createdBy: "user",
            creationSource: input.creationSource,
          })
          .pipe(
            Effect.onError(() => removeAfterFailure(launched.threadId)),
            stageFailed("send"),
          );
        return { threadId: launched.threadId, projectId: project.id, started: true };
      }),
    );
  });
  return IssueStartDevelopment.of({ startDevelopment });
});

export const layer = Layer.effect(IssueStartDevelopment, make);
