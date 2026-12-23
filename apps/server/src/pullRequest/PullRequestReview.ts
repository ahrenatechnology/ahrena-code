import {
  type AuthSessionId,
  CommandId,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  defaultInstanceIdForDriver,
  FRAMEWORK_REVISION,
  isProviderAvailable,
  MessageId,
  PullRequestStartReviewError,
  resolveReportedProviderEnabled,
  supportsFrameworkAgents,
  ThreadId,
  type ModelSelection,
  type OrchestrationProjectShell,
  type OrchestrationV2CreationSource,
  type ProjectId,
  type PullRequestStartReviewInput,
  type PullRequestStartReviewRefusal,
  type PullRequestStartReviewResult,
  type ServerProvider,
  type ServerSettings as ServerSettingsValues,
} from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PullRequestService from "./PullRequestService.ts";
import { resolveTarget, type ResolvedTarget } from "./pullRequestTarget.ts";

export interface ReviewTarget {
  readonly target: ResolvedTarget;
  readonly title: string;
}

export class PullRequestReview extends Context.Service<
  PullRequestReview,
  {
    /** An open pull request of a repository the project checks out, or the refusal. */
    readonly resolveReviewTarget: (
      input: PullRequestStartReviewInput,
    ) => Effect.Effect<ReviewTarget, PullRequestStartReviewError>;
    readonly startReview: (
      input: PullRequestStartReviewInput & {
        readonly creationSource: OrchestrationV2CreationSource;
        /** The caller's auth session, which keeps its `clientRequestId` apart from another's. */
        readonly sessionId: AuthSessionId;
      },
    ) => Effect.Effect<
      // `resumed` marks a replayed `clientRequestId`, a start already counted.
      PullRequestStartReviewResult & { readonly resumed: boolean },
      PullRequestStartReviewError
    >;
  }
>()("ahrena-code/pullRequest/PullRequestReview") {}

const REVIEW_AGENT = {
  id: "ahrena-engineering-code-review:argos",
  revision: FRAMEWORK_REVISION,
} as const;

const refuse = (reason: PullRequestStartReviewRefusal) =>
  new PullRequestStartReviewError({ reason });

// Neither the caller nor the log gets the cause's text, which can carry a path or a token.
export const dependencyFailed = Effect.fn("PullRequestReview.dependencyFailed")(function* (
  operation: string,
  reason: PullRequestStartReviewRefusal,
  cause: { readonly _tag: string },
) {
  const correlationId = yield* randomUuidV4;
  yield* Effect.logWarning("pullRequests.startReview failed", {
    operation,
    causeTag: cause._tag,
    correlationId,
  });
  return yield* new PullRequestStartReviewError({ reason, correlationId });
});

const readFailed = (error: PullRequestService.PullRequestError) =>
  error._tag === "PullRequestOperationError" && error.reason === "not-found"
    ? Effect.fail(refuse("pull-request-not-open"))
    : dependencyFailed("read-pull-request", "review-unavailable", error);

/** The web composer's provider default: the first driver's ready instance, then any usable one. */
function providerDefaultSelection(
  providers: ReadonlyArray<ServerProvider>,
  settings: ServerSettingsValues,
  projectId: ProjectId,
): ModelSelection | null {
  const isDefaultInstance = (provider: ServerProvider) =>
    provider.instanceId === defaultInstanceIdForDriver(provider.driver);
  const usable = providers
    .filter(
      (provider) =>
        isProviderAvailable(provider) &&
        provider.enabled &&
        resolveReportedProviderEnabled(settings, projectId, provider),
    )
    .toSorted((a, b) => Number(isDefaultInstance(b)) - Number(isDefaultInstance(a)));
  const pick = (candidates: ReadonlyArray<ServerProvider>) =>
    candidates.find((provider) => provider.status === "ready") ??
    candidates.find((provider) => provider.status !== "error");
  const provider =
    pick(usable.filter((candidate) => candidate.driver === providers[0]?.driver)) ?? pick(usable);
  if (provider === undefined) return null;
  const builtIn = provider.models.filter((model) => !model.isCustom);
  const model =
    builtIn.find((candidate) => candidate.isDefault)?.slug ??
    builtIn[0]?.slug ??
    provider.models[0]?.slug ??
    DEFAULT_MODEL_BY_PROVIDER[provider.driver];
  return model === undefined ? null : { instanceId: provider.instanceId, model };
}

const make = Effect.gen(function* () {
  const projects = yield* ProjectService.ProjectService;
  const pullRequests = yield* PullRequestService.PullRequestService;
  const threadLaunch = yield* ThreadLaunchService.ThreadLaunchService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const digest = yield* Digest.Digest;

  const requireProject = Effect.fn("PullRequestReview.requireProject")(function* (
    projectId: ProjectId,
  ) {
    const project = yield* projects
      .getShell(projectId)
      .pipe(Effect.catch((error) => dependencyFailed("read-project", "review-unavailable", error)));
    if (Option.isNone(project)) return yield* refuse("project-not-found");
    return project.value;
  });

  const resolveReviewTarget: PullRequestReview["Service"]["resolveReviewTarget"] = Effect.fn(
    "PullRequestReview.resolveReviewTarget",
  )(function* ({ projectId, url }) {
    // The parse error says only that the URL is not one, which the reason already does.
    const target = yield* resolveTarget({ url }, undefined).pipe(
      Effect.mapError(() => refuse("invalid-url")),
    );
    yield* requireProject(projectId);
    const ref = {
      projectId,
      host: target.host,
      repository: target.repository,
      number: target.number,
    };
    const linked = yield* pullRequests.linksRepository(ref).pipe(Effect.catch(readFailed));
    if (!linked) return yield* refuse("repository-not-linked");
    const summary = yield* pullRequests
      .summary(ref, { bypassCache: true })
      .pipe(Effect.catch(readFailed));
    if (summary.state !== "open") return yield* refuse("pull-request-not-open");
    return { target, title: summary.title };
  });

  // The project's defaults, as the composer reads them: clients send no model or mode.
  const resolveRuntime = Effect.fn("PullRequestReview.resolveRuntime")(function* (
    project: OrchestrationProjectShell,
  ) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.catch((error) => dependencyFailed("read-settings", "review-unavailable", error)),
    );
    if (!settings.frameworkAgentCatalogEnabled) return yield* refuse("review-unavailable");
    const defaults = resolveProjectSettings(settings, project.id, project).settings;
    const providers = yield* providerRegistry.getProviders;
    const { selection } = resolveNewThreadModelSelection({
      defaultSelection:
        defaults.defaultModelSelection ?? providerDefaultSelection(providers, settings, project.id),
      fallbackSelection: settings.fallbackModelSelection,
      providers,
      settings,
      projectId: project.id,
      now: DateTime.toEpochMillis(yield* DateTime.now),
    });
    const driver = providers.find(
      (provider) => provider.instanceId === selection?.instanceId,
    )?.driver;
    if (!selection || !driver || !supportsFrameworkAgents(driver, true)) {
      return yield* refuse("review-unavailable");
    }
    return { modelSelection: selection, runtimeMode: defaults.defaultRuntimeMode };
  });

  // A retry with the same key derives the same ids, and the launch service replays
  // a command it already accepted.
  const retryableCommandId = Effect.fn("PullRequestReview.retryableCommandId")(function* (
    parts: readonly [AuthSessionId, ProjectId, string],
  ) {
    // oxlint-disable-next-line effecttsgo/global-json-in-effect -- a JSON tuple keeps the parts apart.
    const bytes = new TextEncoder().encode(JSON.stringify(parts));
    const hash = yield* digest.digest(Digest.sha256, bytes);
    return CommandId.make(`server:pull-request-review:${Hex.encode(hash)}`);
  });

  const planNewLaunch = Effect.fn("PullRequestReview.planNewLaunch")(function* (
    projectId: ProjectId,
    url: string,
  ) {
    const review = yield* resolveReviewTarget({ projectId, url });
    const runtime = yield* resolveRuntime(yield* requireProject(projectId));
    return { title: review.title, reviewPullRequest: review.target, ...runtime };
  });

  // As an MCP launch retry: it keeps what the thread started with and skips the
  // checks only a new launch needs, since the pull request may have merged since.
  const planReplay = Effect.fn("PullRequestReview.planReplay")(function* (threadId: ThreadId) {
    const thread = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.catch((error) => dependencyFailed("read-thread", "review-unavailable", error)));
    if (thread === null || thread.deletedAt !== null) return undefined;
    const { title, modelSelection, runtimeMode } = thread;
    return { title, modelSelection, runtimeMode };
  });

  const startReview: PullRequestReview["Service"]["startReview"] = Effect.fn(
    "PullRequestReview.startReview",
  )(function* ({ projectId, url, creationSource, sessionId, clientRequestId }) {
    const commandId =
      clientRequestId === undefined
        ? CommandId.make(`server:pull-request-review:${yield* randomUuidV4}`)
        : yield* retryableCommandId([sessionId, projectId, clientRequestId]);
    const threadId = ThreadId.make(commandId);
    const replay = clientRequestId === undefined ? undefined : yield* planReplay(threadId);
    const plan = replay ?? (yield* planNewLaunch(projectId, url));
    const launched = yield* threadLaunch
      .launch({
        commandId,
        // Only a retry has to find its thread again; otherwise the launch allocates the id.
        ...(clientRequestId === undefined ? {} : { threadId }),
        projectId,
        titleRenamed: true,
        agentSelection: REVIEW_AGENT,
        ...plan,
        interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId: MessageId.make(commandId),
          text: url,
          attachments: [],
        },
        createdBy: "user",
        creationSource,
      })
      .pipe(
        Effect.catch((error) =>
          dependencyFailed(
            "launch",
            error._tag === "ThreadManagementProviderInstanceDisabledError"
              ? "review-unavailable"
              : "launch-failed",
            error,
          ),
        ),
      );
    return { threadId: launched.threadId, resumed: launched.resumed };
  });

  return PullRequestReview.of({ resolveReviewTarget, startReview });
});

export const layer = Layer.effect(PullRequestReview, make);
