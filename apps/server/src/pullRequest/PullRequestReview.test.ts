import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthSessionId,
  CLIENT_GUARDED_RPC_SCOPES,
  FRAMEWORK_REVISION,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  PullRequestOperationError,
  PullRequestStartReviewError,
  PullRequestStartReviewInput,
  SourceControlProviderKind,
  ThreadId,
  WS_METHODS,
  WsRpcGroup,
  type ModelSelection,
  type OrchestrationProjectShell,
  type PullRequestState,
  type ServerProvider,
  type ServerSettings as ServerSettingsValues,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { pullRequestServiceTestLayer } from "../../testkit/PullRequestFixtures.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PullRequestReview from "./PullRequestReview.ts";

const URL_42 = "https://github.com/Acme/App/pull/42";
const projectId = ProjectId.make("project:app");
const projectModel: ModelSelection = {
  instanceId: ProviderInstanceId.make("claudeAgent"),
  model: "claude-opus",
};

const project = (defaultModelSelection: ModelSelection | null): OrchestrationProjectShell => ({
  id: projectId,
  title: "app",
  workspaceRoot: "/w/app",
  defaultModelSelection,
  scripts: [],
  createdAt: "2026-07-01T00:00:00Z",
  updatedAt: "2026-07-01T00:00:00Z",
});

const provider = (driver: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make(driver),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  status: "ready",
  version: null,
  auth: { status: "authenticated" },
  checkedAt: "2026-07-01T00:00:00Z",
  models: [
    { slug: "first", name: "First", isCustom: false, capabilities: null },
    { slug: "preferred", name: "Preferred", isCustom: false, isDefault: true, capabilities: null },
  ],
  slashCommands: [],
  skills: [],
});

interface World {
  readonly state?: PullRequestState;
  readonly linked?: boolean;
  readonly missingProject?: boolean;
  readonly defaultModel?: ModelSelection | null;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly settings?: Partial<ServerSettingsValues>;
  readonly readFailure?: PullRequestOperationError;
  readonly launchFailure?: boolean;
}

const harness = (world: World = {}) => {
  const launched: Array<ThreadLaunchService.ThreadLaunchInput> = [];
  const layer = PullRequestReview.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ProjectService.ProjectService, {
          getShell: () =>
            Effect.succeed(
              world.missingProject
                ? Option.none()
                : Option.some(
                    project(world.defaultModel === undefined ? projectModel : world.defaultModel),
                  ),
            ),
        } satisfies Pick<ProjectService.ProjectService["Service"], "getShell"> as never),
        pullRequestServiceTestLayer({
          linksRepository: () => Effect.succeed(world.linked ?? true),
          summary: (ref) =>
            world.readFailure
              ? Effect.fail(world.readFailure)
              : Effect.succeed({
                  provider: SourceControlProviderKind.make("github"),
                  projectId,
                  repository: ref.repository,
                  number: ref.number,
                  title: "Cancel orders",
                  url: URL_42,
                  state: world.state ?? "open",
                  headBranch: "feat",
                  baseBranch: "main",
                  updatedAt: "2026-07-01T00:00:00Z",
                }),
        }),
        Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
          launch: (input) => {
            launched.push(input);
            return world.launchFailure
              ? Effect.fail(
                  new ThreadLaunchService.ThreadLaunchError({
                    operation: "create-thread",
                    commandId: input.commandId,
                    projectId: input.projectId,
                    cause: new Error("secret-detail /home/someone"),
                  }),
                )
              : Effect.succeed({
                  threadId: input.threadId ?? ThreadId.make("thread:review"),
                  // The service reads only the thread id of a launch.
                  projection: {} as never,
                  resumed:
                    launched.filter((other) => other.commandId === input.commandId).length > 1,
                });
          },
        } satisfies Pick<ThreadLaunchService.ThreadLaunchService["Service"], "launch"> as never),
        Layer.succeed(ThreadManagement.ThreadManagementService, {
          getThreadShell: (threadId) => {
            const thread = launched.find((input) => input.threadId === threadId);
            // The service reads only these fields of a launched thread.
            return Effect.succeed(thread ? ({ ...thread, deletedAt: null } as never) : null);
          },
        } satisfies Pick<
          ThreadManagement.ThreadManagementService["Service"],
          "getThreadShell"
        > as never),
        ProviderRegistryMock.layer(world.providers ?? [provider("claudeAgent")]),
        ServerSettings.layerTest(world.settings ?? {}).pipe(Layer.orDie),
        NodeCrypto.layer,
      ),
    ),
  );
  const start = (url = URL_42, clientRequestId?: string) =>
    PullRequestReview.PullRequestReview.pipe(
      Effect.flatMap((review) =>
        review.startReview({
          projectId,
          url,
          creationSource: "web",
          sessionId: AuthSessionId.make("session:web"),
          ...(clientRequestId === undefined ? {} : { clientRequestId }),
        }),
      ),
      Effect.provide(layer),
    );
  return { launched, start };
};

const decodeStartReviewInput = Schema.decodeUnknownSync(PullRequestStartReviewInput);

describe("PullRequestReview", () => {
  it("#626/AC-1 declares a client RPC guarded by the operate scope that takes no agent input", () => {
    expect(WsRpcGroup.requests.has(WS_METHODS.pullRequestsStartReview)).toBe(true);
    expect(CLIENT_GUARDED_RPC_SCOPES[WS_METHODS.pullRequestsStartReview]).toBe(
      AuthOrchestrationOperateScope,
    );
    expect(
      decodeStartReviewInput({
        projectId,
        url: ` ${URL_42} `,
        reviewPullRequest: { number: 1 },
        modelSelection: projectModel,
      }),
    ).toEqual({ projectId, url: URL_42 });
  });

  it.effect("#626/AC-1 launches an Argos thread on the pull request the server resolved", () =>
    Effect.gen(function* () {
      const { launched, start } = harness({
        settings: { defaultRuntimeMode: "auto-accept-edits" },
      });
      expect(yield* start()).toMatchObject({ threadId: "thread:review" });
      expect(launched).toHaveLength(1);
      expect(launched[0]).toMatchObject({
        projectId,
        title: "Cancel orders",
        titleRenamed: true,
        agentSelection: {
          id: "ahrena-engineering-code-review:argos",
          revision: FRAMEWORK_REVISION,
        },
        modelSelection: projectModel,
        runtimeMode: "auto-accept-edits",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: { text: URL_42, attachments: [] },
        reviewPullRequest: { host: "github.com", repository: "acme/app", number: 42, url: URL_42 },
        createdBy: "user",
        creationSource: "web",
      });
    }),
  );

  it.effect("#626/AC-1 uses the provider's default model when the project names none", () =>
    Effect.gen(function* () {
      const { launched, start } = harness({ defaultModel: null });
      yield* start();
      expect(launched[0]?.modelSelection).toEqual({
        instanceId: "claudeAgent",
        model: "preferred",
      });
    }),
  );

  it.effect("#626/AC-1 replays a retried request onto its first thread, even once merged", () =>
    Effect.gen(function* () {
      const world: { state: PullRequestState } = { state: "open" };
      const { launched, start } = harness(world);
      const first = yield* start(URL_42, "retry-1");
      world.state = "merged";
      const second = yield* start(URL_42, "retry-1");
      expect(second.threadId).toBe(first.threadId);
      expect(first).toMatchObject({ resumed: false });
      expect(second).toMatchObject({ resumed: true });
      expect(new Set(launched.map((input) => input.commandId)).size).toBe(1);
    }),
  );

  it.effect.each([
    [
      "invalid-url",
      "a URL that is not a pull request",
      "https://github.com/acme/app/issues/42",
      {},
    ],
    ["project-not-found", "an unknown project", URL_42, { missingProject: true }],
    ["repository-not-linked", "a repository outside the project", URL_42, { linked: false }],
    ["pull-request-not-open", "a merged or closed pull request", URL_42, { state: "merged" }],
  ] as const)("#626/AC-2 refuses with %s for %s and launches nothing", ([reason, , url, world]) =>
    Effect.gen(function* () {
      const { launched, start } = harness(world);
      const error = yield* start(url).pipe(Effect.flip);
      expect(error).toBeInstanceOf(PullRequestStartReviewError);
      expect(error.reason).toBe(reason);
      expect(launched).toHaveLength(0);
    }),
  );

  it.effect.each([
    ["pull-request-not-open", "not-found"],
    ["review-unavailable", undefined],
  ] as const)(
    "#626/AC-2 answers %s without the host's text when the read fails",
    ([reason, readReason]) =>
      Effect.gen(function* () {
        const { launched, start } = harness({
          readFailure: new PullRequestOperationError({
            operation: "summary",
            detail: "secret-detail /home/someone",
            ...(readReason ? { reason: readReason } : {}),
          }),
        });
        const error = yield* start().pipe(Effect.flip);
        expect(error.reason).toBe(reason);
        expect(JSON.stringify(error) + error.message).not.toContain("secret-detail");
        expect(launched).toHaveLength(0);
      }),
  );

  it.effect.each([
    ["the role catalog is off", { settings: { frameworkAgentCatalogEnabled: false } }],
    ["no model is available", { defaultModel: null, providers: [] }],
    [
      "the provider cannot run roles",
      {
        defaultModel: { instanceId: ProviderInstanceId.make("devReplay"), model: "first" },
        providers: [provider("devReplay")],
      },
    ],
  ] as const)("refuses with review-unavailable when %s", ([, world]) =>
    Effect.gen(function* () {
      const { launched, start } = harness(world);
      expect((yield* start().pipe(Effect.flip)).reason).toBe("review-unavailable");
      expect(launched).toHaveLength(0);
    }),
  );

  it.effect("answers a failed launch with a correlation id and none of the cause", () =>
    Effect.gen(function* () {
      const { start } = harness({ launchFailure: true });
      const error = yield* start().pipe(Effect.flip);
      expect(error.reason).toBe("launch-failed");
      expect(error.correlationId).toBeDefined();
      expect(JSON.stringify(error) + error.message).not.toContain("secret-detail");
    }),
  );
});
