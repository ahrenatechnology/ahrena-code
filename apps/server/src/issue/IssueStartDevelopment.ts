import {
  ATHENA_FRAMEWORK_AGENT,
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  IssueOperationError,
  IssueTrackerKind,
  MessageId,
  ThreadId,
  ThreadIssueKey,
  threadIssueKeyOf,
  type IssueError,
  type ModelSelection,
  type OrchestrationV2CreationSource,
  type RuntimeMode,
  type ProjectId,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as IssueLinkedSessions from "./IssueLinkedSessions.ts";
import * as IssueService from "./IssueService.ts";
import {
  composeFirstMessage,
  decideStart,
  linkedSessionState,
  resolveModelSelection,
} from "./startDevelopment.ts";

export class IssueClosedError extends Schema.TaggedError<IssueClosedError>()(
  "IssueClosedError",
  ThreadIssueKey.fields,
) {
  override get message(): string {
    return "Development cannot start on a closed issue.";
  }
}

export class IssueModelRequiredError extends Schema.TaggedError<IssueModelRequiredError>()(
  "IssueModelRequiredError",
  ThreadIssueKey.fields,
) {
  override get message(): string {
    return "Development needs a model: none was given and the project has no default.";
  }
}

export class IssueUnmappedRepositoryError extends Schema.TaggedError<IssueUnmappedRepositoryError>()(
  "IssueUnmappedRepositoryError",
  ThreadIssueKey.fields,
) {
  override get message(): string {
    return `No project is mapped to repository ${this.scope}.`;
  }
}

export class StartDevelopmentFailedError extends Schema.TaggedError<StartDevelopmentFailedError>()(
  "StartDevelopmentFailedError",
  {
    ...ThreadIssueKey.fields,
    stage: Schema.Literals(["launch", "link", "send"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Development could not be started: the thread ${this.stage} failed.`;
  }
}

export type StartDevelopmentError =
  | IssueClosedError
  | IssueModelRequiredError
  | IssueUnmappedRepositoryError
  | StartDevelopmentFailedError
  | IssueError;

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

/**
 * PENDING THE OWNER'S DECISION (approval policy): the runtime mode and interaction mode of the
 * thread this service starts. Today it takes the server's default runtime mode and the default
 * interaction mode, as any new thread does. Change the approval policy here only.
 */
const startedThreadMode = (settings: { readonly defaultRuntimeMode: RuntimeMode }) => ({
  runtimeMode: settings.defaultRuntimeMode,
  interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
});

/**
 * PENDING THE OWNER'S DECISION (issue text in the first message): what of the issue the first message carries.
 * Today it is the domain's composed message, which includes the issue body, so commands,
 * installs or URLs written in the issue text reach the agent as given. Change it here only.
 */
const firstMessageFor = (issue: {
  readonly title: string;
  readonly body: string | null;
  readonly url: string;
}) => composeFirstMessage({ title: issue.title, body: issue.body, url: issue.url });

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const issues = yield* IssueService.IssueService;
  const linkedSessions = yield* IssueLinkedSessions.IssueLinkedSessions;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const threadIssues = yield* ThreadIssueService.ThreadIssueService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const serverSettings = yield* ServerSettings.ServerSettingsService;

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
            state: linkedSessionState({ latestRunStatus: session.latestRunStatus }),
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

        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError(
            (cause) =>
              new IssueOperationError({
                operation: "startDevelopment",
                detail: "The server settings could not be read.",
                cause,
              }),
          ),
        );
        const commandId = CommandId.make(`server:start-development:${yield* randomUuidV4}`);
        const launched = yield* threadLaunch
          .launch({
            commandId,
            projectId: project.id,
            title: `${issue.displayKey} ${issue.title}`,
            titleRenamed: true,
            agentSelection: ATHENA_FRAMEWORK_AGENT,
            modelSelection: model.selection,
            ...startedThreadMode(settings),
            workspaceStrategy: { type: "root" },
            createdBy: "user",
            creationSource: input.creationSource,
          })
          .pipe(
            Effect.mapError(
              (cause) => new StartDevelopmentFailedError({ ...issueKey, stage: "launch", cause }),
            ),
          );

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
            Effect.onError(() =>
              threadIssues
                .unlink({ threadId: launched.threadId, key: issueKey })
                .pipe(Effect.ignore),
            ),
            Effect.mapError(
              (cause) => new StartDevelopmentFailedError({ ...issueKey, stage: "link", cause }),
            ),
          );

        // The first message goes last: a thread that could not be linked never receives it.
        const messageId = MessageId.make(`server:start-development:${yield* randomUuidV4}`);
        yield* threads
          .sendToThread({
            projectId: project.id,
            commandId: CommandId.make(`server:start-development:${yield* randomUuidV4}`),
            threadId: launched.threadId,
            messageId,
            text: firstMessageFor(issue),
            attachments: [],
            mode: "queue",
            createdBy: "user",
            creationSource: input.creationSource,
          })
          .pipe(
            Effect.onError(() =>
              threadIssues
                .unlink({ threadId: launched.threadId, key: issueKey })
                .pipe(Effect.ignore),
            ),
            Effect.mapError(
              (cause) => new StartDevelopmentFailedError({ ...issueKey, stage: "send", cause }),
            ),
          );
        return { threadId: launched.threadId, projectId: project.id, started: true };
      }),
    );
  });
  return IssueStartDevelopment.of({ startDevelopment });
});

export const layer = Layer.effect(IssueStartDevelopment, make);
