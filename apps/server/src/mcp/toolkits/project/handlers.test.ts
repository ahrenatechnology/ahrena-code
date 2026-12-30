import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import { McpSessionRegistry } from "../../McpSessionRegistry.ts";
// oxlint-disable effecttsgo/node-builtin-import -- a directory junction needs no privilege on Windows.
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AHRENA_AUTO_ID,
  EnvironmentId,
  FRAMEWORK_REVISION,
  EventId,
  type FrameworkAgentSelection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2ThreadShell,
  type RuntimeMode,
  type ServerProvider,
  SourceControlProviderKind,
  PullRequestOperationError,
  type PullRequestState,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import { pullRequestServiceTestLayer } from "../../../../testkit/PullRequestFixtures.ts";
import { OrchestratorRuntimeModeAboveCeilingError } from "../../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadImportService from "../../../orchestration-v2/ThreadImportService.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ProviderRegistryMock from "../../../provider/testUtils/providerRegistryMock.ts";
import * as PullRequestReview from "../../../pullRequest/PullRequestReview.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ProjectHandlers from "./handlers.ts";
import { ProjectToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment");

interface AgentSettings {
  readonly frameworkAgentCatalogEnabled?: boolean;
  readonly frameworkAutoEnabled?: boolean;
  readonly autoDisplayName?: string;
  readonly frameworkAgentDefaults?: Record<ProjectId, FrameworkAgentSelection | null>;
}

const clientLaunchHarness = (input: {
  readonly runtimeModeCeiling: RuntimeMode;
  readonly pullRequests?: boolean;
  readonly linked?: boolean;
  readonly defaultRuntimeMode?: RuntimeMode;
  readonly defaultThreadEnvMode?: "local" | "worktree";
  readonly fallbackModel?: ModelSelection;
  readonly providers?: readonly ServerProvider[];
  /** Where Settings saves a project's model; the legacy project field stays null. */
  readonly overrideModel?: ModelSelection;
  readonly defaultAutoPull?: boolean;
  readonly launched: Array<ThreadLaunch.ThreadLaunchInput>;
  readonly workspaceRoot?: string;
  readonly checkWorktreeBase?: ThreadLaunch.ThreadLaunchService["Service"]["checkWorktreeBase"];
  readonly hostedAppUrl?: string;
  /** The orchestrator refuses the new thread's mode, as under a managed ceiling. */
  readonly refusedByCeiling?: true;
  /** A thread making the call, instead of a client. */
  readonly callerRecords?: {
    readonly runs: ReadonlyArray<unknown>;
    readonly messages: ReadonlyArray<unknown>;
  };
  readonly callerThread?: OrchestrationV2ThreadShell;
  /** The thread whose agent opened the caller's. */
  readonly openerThread?: OrchestrationV2ThreadShell;
  /** What the linked environments answer, as the peer forwarding relays it. */
  readonly peerForwarding?: Partial<PeerForwarding.PeerForwarding["Service"]>;
  readonly isScratchProject?: (projectId: ProjectId) => boolean;
  readonly onDeleteProject?: (projectId: ProjectId) => void;
  readonly importThread?: ThreadImportService.ThreadImportService["Service"]["importThread"];
  /** What the host says of a pull request a review names. */
  readonly pullRequestState?: PullRequestState;
  readonly pullRequestReadFails?: boolean;
  /** Labs settings the new thread's default agent follows. */
  readonly agentSettings?: AgentSettings;
}) => {
  const projectId = ProjectId.make("project:client-target");
  const modelSelection = {
    instanceId: ProviderInstanceId.make("claudeAgent"),
    model: "claude-opus",
  };
  const projectDefaultModel = input.overrideModel === undefined ? modelSelection : null;
  const workspaceRoot = input.workspaceRoot ?? "/projects/client-target";

  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-client-launch-",
    name: "mcp-project-handlers",
    environmentDescriptor: {
      environmentId,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
    settings: {
      fallbackModelSelection: input.fallbackModel ?? null,
      ...input.agentSettings,
      ...(input.defaultAutoPull === undefined ? {} : { defaultAutoPull: input.defaultAutoPull }),
      ...(input.defaultRuntimeMode === undefined
        ? {}
        : { defaultRuntimeMode: input.defaultRuntimeMode }),
      ...(input.defaultThreadEnvMode === undefined
        ? {}
        : { defaultThreadEnvMode: input.defaultThreadEnvMode }),
      ...(input.overrideModel === undefined
        ? {}
        : {
            projectSettingsFolded: true,
            projectSettingsOverrides: {
              [projectId]: { defaultModelSelection: input.overrideModel },
            },
          }),
    },
  });
  const layerSeed = Layer.effectDiscard(
    Effect.gen(function* () {
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      yield* projectStore.apply({
        sequence: 1,
        eventId: EventId.make("seed:project:client-target"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: "2026-01-01T00:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: "client-target",
          workspaceRoot,
          defaultModelSelection: projectDefaultModel,
          scripts: [],
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      });
    }),
  );
  const layerSupport = layerSeed.pipe(Layer.provideMerge(layerBase));

  const layerWrappedThreads = Layer.effect(
    ThreadManagement.ThreadManagementService,
    Effect.map(ThreadManagement.ThreadManagementService, (real) =>
      ThreadManagement.ThreadManagementService.of({
        ...real,
        // The seeded caller has no stored messages; the launch gate reads none for it.
        getThreadRecords: (threadId, ...rest) =>
          threadId === input.callerThread?.id
            ? // Only the sections a launch reads are stubbed.
              (Effect.succeed(
                input.callerRecords ?? { messages: [], runs: [] },
              ) as unknown as ReturnType<typeof real.getThreadRecords>)
            : real.getThreadRecords(threadId, ...rest),
        // A thread exists once a launch started it.
        getThreadShell: (threadId) => {
          if (threadId === input.callerThread?.id) return Effect.succeed(input.callerThread);
          if (threadId === input.openerThread?.id) return Effect.succeed(input.openerThread);
          const launch = input.launched.find((candidate) => candidate.threadId === threadId);
          return Effect.succeed(
            launch === undefined
              ? null
              : {
                  ...liveThreadShell(launch.threadId!),
                  projectId: launch.projectId,
                  modelSelection: launch.modelSelection ?? modelSelection,
                  deletedAt: null,
                },
          );
        },
      }),
    ),
  ).pipe(Layer.provide(layerSupport));

  const layerWrappedLaunch = Layer.effect(
    ThreadLaunch.ThreadLaunchService,
    Effect.map(ThreadLaunch.ThreadLaunchService, (real) =>
      ThreadLaunch.ThreadLaunchService.of({
        ...real,
        checkWorktreeBase: input.checkWorktreeBase ?? (() => Effect.void),
        launch: (launch) => {
          input.launched.push(launch);
          if (input.refusedByCeiling) {
            return Effect.fail(
              new ThreadLaunch.ThreadLaunchError({
                operation: "create-thread",
                commandId: launch.commandId,
                projectId: launch.projectId,
                cause: new OrchestratorRuntimeModeAboveCeilingError({
                  commandId: launch.commandId,
                  threadId: launch.threadId ?? ThreadId.make("thread:refused"),
                  refused: "mode",
                  runtimeMode: launch.runtimeMode,
                  maxRuntimeMode: "approval-required",
                  organization: "Example Corp",
                }),
              }),
            );
          }
          const launchedThreadId = launch.threadId ?? ThreadId.make("thread:launched");
          return Effect.succeed({
            threadId: launchedThreadId,
            projection: idleThreadProjection({
              ...liveThreadShell(launchedThreadId, {
                runtimeMode: launch.runtimeMode,
                interactionMode: launch.interactionMode,
              }),
              projectId: launch.projectId,
              title: launch.title,
              modelSelection: launch.modelSelection ?? modelSelection,
            }),
            resumed: false,
          });
        },
      }),
    ),
  ).pipe(Layer.provide(layerSupport));

  const layerWrappedProjects = Layer.effect(
    Project.ProjectService,
    Effect.map(Project.ProjectService, (real) =>
      Project.ProjectService.of({
        ...real,
        workspaceScanDirectory: Effect.succeed,
        ...(input.onDeleteProject === undefined
          ? {}
          : {
              delete: (deleteInput) =>
                Effect.sync(() => {
                  input.onDeleteProject!(deleteInput.projectId);
                }).pipe(Effect.andThen(real.delete(deleteInput))),
            }),
      }),
    ),
  ).pipe(Layer.provide(layerSupport));

  const layerWrappedManagedFolders = Layer.effect(
    ManagedProjectFolders.ManagedProjectFolders,
    Effect.map(ManagedProjectFolders.ManagedProjectFolders, (real) =>
      ManagedProjectFolders.ManagedProjectFolders.of({
        ...real,
        namedProjectsRoot: "/projects",
        isScratchProject: (id) => Effect.succeed(input.isScratchProject?.(id) ?? false),
      }),
    ),
  ).pipe(Layer.provide(layerSupport));

  const layerWrappedImport =
    input.importThread === undefined
      ? Layer.empty
      : Layer.effect(
          ThreadImportService.ThreadImportService,
          Effect.map(ThreadImportService.ThreadImportService, (real) =>
            ThreadImportService.ThreadImportService.of({
              ...real,
              importThread: input.importThread!,
            }),
          ),
        ).pipe(Layer.provide(layerSupport));

  const layerPullRequestReview = PullRequestReview.layer.pipe(
    Layer.provide(
      pullRequestServiceTestLayer({
        linksRepository: () => Effect.succeed(true),
        summary: (ref) =>
          input.pullRequestReadFails
            ? Effect.fail(
                new PullRequestOperationError({ operation: "summary", detail: "secret-detail" }),
              )
            : Effect.succeed({
                provider: SourceControlProviderKind.make("github"),
                projectId: ref.projectId,
                repository: ref.repository,
                number: ref.number,
                title: "Cancel orders",
                url: "https://github.com/acme/app/pull/42",
                state: input.pullRequestState ?? "open",
                headBranch: "feat",
                baseBranch: "main",
                updatedAt: "2026-01-01T00:00:00Z",
              }),
      }),
    ),
    Layer.provide(layerWrappedProjects),
    Layer.provide(layerWrappedLaunch),
    Layer.provide(ProviderRegistryMock.layer(input.providers ?? [])),
    Layer.provide(layerSupport),
  );

  const layerDependencies = Layer.mergeAll(
    layerPullRequestReview,
    layerSupport,
    ProviderRegistryMock.layer(input.providers ?? []),
    Layer.mock(McpProviderSessions)({}),
    Layer.mock(McpSessionRegistry)({}),
    layerWrappedThreads,
    layerWrappedLaunch,
    layerWrappedProjects,
    layerWrappedManagedFolders,
    layerWrappedImport,
    Layer.mock(PeerForwarding.PeerForwarding)(input.peerForwarding ?? {}),
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId,
      requestNamespace: "client:session-1",
      thread:
        input.callerThread === undefined
          ? undefined
          : {
              threadId: input.callerThread.id,
              providerSessionId: "provider-session-caller",
              providerInstanceId: input.callerThread.modelSelection.instanceId,
            },
      client:
        input.callerThread === undefined
          ? {
              sessionId: "session-1",
              label: "Claude Code",
              access: input.runtimeModeCeiling,
              ...(input.linked ? { linked: true } : {}),
              hostedAppUrl: input.hostedAppUrl,
            }
          : undefined,
      issuedAt: 0,
      capabilities: new Set([
        "orchestration" as const,
        ...(input.pullRequests ? ["pull-requests" as const] : []),
      ]),
    }),
    DocumentText.layer.pipe(Layer.provideMerge(NodeServices.layer)),
  );

  return Effect.gen(function* () {
    const built = yield* Layer.build(
      McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(
        Layer.provideMerge(layerDependencies),
      ),
    );
    const toolkit = yield* ProjectToolkit.pipe(Effect.provideContext(built));
    const call = <Name extends keyof typeof ProjectToolkit.tools>(
      name: Name,
      params: Parameters<typeof toolkit.handle<Name>>[1],
    ) =>
      toolkit
        .handle(name, params)
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provideContext(built));
    return { projectId, modelSelection, built, call };
  });
};

it.effect(
  "a client launches with the project's default model and mode, capped at its ceiling",
  () =>
    Effect.gen(function* () {
      const launchWith = Effect.fn("test.launchWith")(function* (
        runtimeModeCeiling: RuntimeMode,
        defaultRuntimeMode: RuntimeMode,
        params: {
          readonly title: string;
          readonly generateTitle?: boolean;
          readonly message?: string;
          readonly outputSchema?: { readonly type: "object" };
          readonly runtimeMode?: RuntimeMode;
          readonly targeted?: false;
          readonly overrideModel?: ModelSelection;
          readonly hostedAppUrl?: string;
          readonly refusedByCeiling?: true;
        },
      ) {
        const { targeted, overrideModel, hostedAppUrl, refusedByCeiling, ...input } = params;
        const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const { projectId, modelSelection, call } = yield* clientLaunchHarness({
              runtimeModeCeiling,
              defaultRuntimeMode,
              launched,
              ...(overrideModel === undefined ? {} : { overrideModel }),
              ...(hostedAppUrl === undefined ? {} : { hostedAppUrl }),
              ...(refusedByCeiling === undefined ? {} : { refusedByCeiling }),
            });
            const result = yield* call(
              "ahrena_thread_launch",
              targeted === false ? input : { ...input, projectId },
            );
            return { result: result.at(-1)?.result, launched, projectId, modelSelection };
          }),
        );
      });

      const belowCeiling = yield* launchWith("full-access", "approval-required", {
        title: "Fix",
        message: "Fix the bug",
      });
      expect(belowCeiling.result).toMatchObject({
        projectId: belowCeiling.projectId,
        modelSelection: belowCeiling.modelSelection,
        link: `[Fix](t3-thread://v2/environment/${belowCeiling.launched[0]?.threadId})`,
      });
      expect(belowCeiling.launched[0]?.runtimeMode).toBe("approval-required");
      expect(belowCeiling.launched[0]?.initialMessage?.senderThreadId).toBeUndefined();
      expect(belowCeiling.launched[0]?.generateTitle).toBeUndefined();
      expect(belowCeiling.launched[0]?.titleRenamed).toBe(true);

      const titled = yield* launchWith("full-access", "full-access", {
        title: "Fix",
        generateTitle: true,
        message: "Fix the bug",
      });
      expect(titled.launched[0]).toMatchObject({ title: "Fix", generateTitle: true });
      expect(titled.launched[0]?.titleRenamed).toBeUndefined();

      for (const message of [undefined, "", " \n "]) {
        const idleTitled = yield* launchWith("full-access", "full-access", {
          title: "Fix",
          generateTitle: true,
          ...(message === undefined ? {} : { message }),
        });
        expect(idleTitled.result).toMatchObject({ code: "invalid_request" });
        expect(idleTitled.launched).toHaveLength(0);
      }

      // Clients that fill every optional field send a blank `message`: the thread starts idle.
      for (const message of ["", " \n "]) {
        const idle = yield* launchWith("full-access", "full-access", { title: "Fix", message });
        expect(idle.launched).toHaveLength(1);
        expect(idle.launched[0]?.initialMessage).toBeUndefined();
        const schemaWithoutAsk = yield* launchWith("full-access", "full-access", {
          title: "Fix",
          message,
          outputSchema: { type: "object" },
        });
        expect(schemaWithoutAsk.result).toMatchObject({ code: "invalid_request" });
        expect(schemaWithoutAsk.launched).toHaveLength(0);
      }

      const aboveCeiling = yield* launchWith("auto-accept-edits", "full-access", {
        title: "Fix",
        hostedAppUrl: "https://t3.example.com",
      });
      expect(aboveCeiling.launched[0]?.runtimeMode).toBe("auto-accept-edits");
      expect(aboveCeiling.result).toMatchObject({
        link: `https://t3.example.com/threads/environment/${encodeURIComponent(aboveCeiling.launched[0]?.threadId ?? "")}`,
      });

      const requested = yield* launchWith("full-access", "approval-required", {
        title: "Fix",
        runtimeMode: "auto",
      });
      expect(requested.launched[0]?.runtimeMode).toBe("auto");

      const escalated = yield* launchWith("auto-accept-edits", "auto-accept-edits", {
        title: "Fix",
        runtimeMode: "full-access",
      });
      expect(escalated.result).toMatchObject({ code: "runtime_mode_escalation_denied" });
      expect(escalated.launched).toHaveLength(0);

      const untargeted = yield* launchWith("full-access", "full-access", {
        title: "Fix",
        targeted: false,
      });
      expect(untargeted.result).toMatchObject({ code: "target_required" });

      const overrideModel = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-settings",
      };
      const fromSettings = yield* launchWith("full-access", "full-access", {
        title: "Fix",
        overrideModel,
      });
      expect(fromSettings.launched[0]?.modelSelection).toEqual(overrideModel);

      // An administrator's ceiling the orchestrator enforces is named, not reported as unavailable.
      const managed = yield* launchWith("full-access", "full-access", {
        title: "Fix",
        refusedByCeiling: true,
      });
      expect(managed.result).toMatchObject({
        code: "invalid_request",
        message: "Example Corp limits threads to Supervised.",
      });
    }),
);

it.effect("a launch steps an inherited mode down to the provider's, and refuses one it lacks", () =>
  Effect.scoped(
    Effect.gen(function* () {
      // Pi offers no Auto; a mode a provider lacks would run as Supervised.
      const pi = ProviderInstanceId.make("pi");
      const launchPi = Effect.fn("test.launchPi")(function* (runtimeMode?: RuntimeMode) {
        const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
        const { projectId, call } = yield* clientLaunchHarness({
          runtimeModeCeiling: "auto",
          launched,
          providers: [
            {
              instanceId: pi,
              driver: ProviderDriverKind.make("pi"),
              enabled: true,
              installed: true,
              status: "ready",
              version: null,
              auth: { status: "authenticated" },
              checkedAt: "2026-01-01T00:00:00Z",
              models: [],
              slashCommands: [],
              skills: [],
              supportedRuntimeModes: ["approval-required", "auto-accept-edits", "full-access"],
            },
          ],
        });
        const result = yield* call("ahrena_thread_launch", {
          projectId,
          title: "Fix",
          modelSelection: { instanceId: pi, model: "pi-model" },
          ...(runtimeMode === undefined ? {} : { runtimeMode }),
        });
        return { result: result.at(-1)?.result, launched };
      });

      const inherited = yield* launchPi();
      expect(inherited.launched[0]?.runtimeMode).toBe("auto-accept-edits");

      const requested = yield* launchPi("auto");
      expect(requested.result).toMatchObject({ code: "invalid_request" });
      expect(requested.launched).toHaveLength(0);

      const offered = yield* launchPi("approval-required");
      expect(offered.launched[0]?.runtimeMode).toBe("approval-required");
    }),
  ),
);

it.effect("#551/AC-2 refuses a launch titled after a role or an agent and creates no thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched,
      });
      for (const title of ["Tech lead", "Athena", "Ahrena Auto"]) {
        const result = yield* call("ahrena_thread_launch", { projectId, title });
        expect(result.at(-1)?.result).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("names a role or an agent"),
        });
      }
      expect(launched).toHaveLength(0);
      // a title that names the work is the thread's name.
      const named = yield* call("ahrena_thread_launch", { projectId, title: "Fix login (#12)" });
      expect(launched.map((launch) => launch.title)).toEqual(["Fix login (#12)"]);
      expect(named.at(-1)?.result).not.toMatchObject({ code: "invalid_request" });
    }),
  ),
);

it.effect("#551/AC-1 refuses a launch with no title or a blank one and creates no thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched,
      });
      for (const params of [{ projectId }, { projectId, title: "   " }]) {
        const result = yield* call("ahrena_thread_launch", params);
        expect(result.at(-1)?.result).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("`title` is required"),
        });
      }
      expect(launched).toHaveLength(0);
    }),
  ),
);

it.effect("#551/AC-5 launches without a title only when the title is generated from the task", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched,
      });
      const result = yield* call("ahrena_thread_launch", {
        projectId,
        generateTitle: true,
        message: "Diagnose the WS connection (#551)",
      });
      expect(result.at(-1)?.result).not.toMatchObject({ code: "invalid_request" });
      expect(launched.map((launch) => launch.title)).toEqual(["New thread"]);
    }),
  ),
);

const workflowRun = {
  environmentId: EnvironmentId.make("env-a"),
  runId: RunId.make("run-1"),
  workflow: "fix",
  step: "write",
};

it.effect(
  "#551/AC-1 #551/AC-2 a local launch cannot skip the title gate by naming a workflow run",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
        const { projectId, call } = yield* clientLaunchHarness({
          runtimeModeCeiling: "full-access",
          launched,
        });
        for (const params of [
          { projectId, workflowRun },
          { projectId, workflowRun, title: "   " },
          { projectId, workflowRun, title: "Tech lead" },
        ]) {
          const result = yield* call("ahrena_thread_launch", params as never);
          expect(result.at(-1)?.result).toMatchObject({ code: "invalid_request" });
        }
        expect(launched).toHaveLength(0);
      }),
    ),
);

it.effect("#551/AC-1 a linked workflow step with a blank or missing title is refused", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        linked: true,
        launched,
      });
      for (const params of [
        { projectId, workflowRun },
        { projectId, workflowRun, title: "  " },
      ]) {
        const result = yield* call("ahrena_thread_launch", params as never);
        expect(result.at(-1)?.result).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("`title` is required"),
        });
      }
      expect(launched).toHaveLength(0);
      // the step's own name is not a role or a copy: it is its title.
      yield* call("ahrena_thread_launch", { projectId, workflowRun, title: "fix: write" } as never);
      expect(launched.map((launch) => launch.title)).toEqual(["fix: write"]);
    }),
  ),
);

it.effect("#551/AC-5 a blank title never becomes the name of a generated-title thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched,
      });
      yield* call("ahrena_thread_launch", {
        projectId,
        generateTitle: true,
        title: "  ",
        message: "Diagnose the WS connection (#551)",
      });
      expect(launched.map((launch) => launch.title)).toEqual(["New thread"]);
    }),
  ),
);

it.effect("launches a review only with PR access and a recognized URL", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const url = "https://github.com/Acme/App/pull/42";
      for (const pullRequests of [false, true]) {
        const { projectId, modelSelection, call } = yield* clientLaunchHarness({
          runtimeModeCeiling: "full-access",
          launched,
          pullRequests,
        });
        const launch = (reviewPullRequest: string) =>
          call("ahrena_thread_launch", {
            projectId,
            modelSelection,
            title: "Review PR 42",
            reviewPullRequest,
          });
        if (!pullRequests) {
          expect((yield* launch(url)).at(-1)?.result).toMatchObject({ code: "capability_denied" });
          continue;
        }
        expect(
          (yield* launch("https://github.com/Acme/App/issues/42")).at(-1)?.result,
        ).toMatchObject({ code: "invalid_request" });
        expect(launched).toHaveLength(0);
        yield* launch(url);
        expect(launched[0]?.reviewPullRequest).toEqual({
          host: "github.com",
          repository: "acme/app",
          number: 42,
          url,
        });
      }
    }),
  ),
);

it.effect("#626/AC-4 refuses an MCP review of a pull request that is no longer open", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, modelSelection, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched,
        pullRequests: true,
        pullRequestState: "merged",
      });
      const result = yield* call("ahrena_thread_launch", {
        projectId,
        modelSelection,
        title: "Review PR 42",
        reviewPullRequest: "https://github.com/acme/app/pull/42",
      });
      expect(result.at(-1)?.result).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining("not open"),
      });
      expect(launched).toHaveLength(0);
    }),
  ),
);

it.effect("#626/AC-4 answers an MCP review read failure with a correlation id only", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, modelSelection, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched,
        pullRequests: true,
        pullRequestReadFails: true,
      });
      const result = yield* call("ahrena_thread_launch", {
        projectId,
        modelSelection,
        title: "Review PR 42",
        reviewPullRequest: "https://github.com/acme/app/pull/42",
      });
      expect(result.at(-1)?.result).toMatchObject({
        code: "orchestration_error",
        message: expect.stringContaining("Correlation id:"),
      });
      expect(JSON.stringify(result)).not.toContain("secret-detail");
      expect(launched).toHaveLength(0);
    }),
  ),
);

it.effect("a worker launched by a thread starts with that thread's tool overrides", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const toolOverrides = { mcpServers: { github: true }, skills: { "grill-me": false } };
      const { projectId, modelSelection, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched,
        callerThread: {
          ...liveThreadShell(ThreadId.make("thread:bot"), {
            runtimeMode: "full-access",
            interactionMode: "default",
            activeRunId: RunId.make("run:bot"),
          }),
          projectId: ProjectId.make("project:client-target"),
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus",
          },
          toolOverrides,
        },
      });
      yield* call("ahrena_thread_launch", {
        projectId,
        title: "Check the tool overrides",
        modelSelection,
      });

      expect(launched[0]?.toolOverrides).toEqual(toolOverrides);
    }),
  ),
);

it.effect("a launch with a model its provider does not advertise creates no thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const providers: ServerProvider[] = ["claudeAgent", "codex"].map((driver) => ({
        instanceId: ProviderInstanceId.make(driver),
        driver: ProviderDriverKind.make(driver),
        enabled: true,
        installed: true,
        status: "ready",
        version: null,
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00Z",
        models: [
          driver === "claudeAgent"
            ? {
                slug: "claude-opus",
                name: "Opus",
                aliases: ["opus"],
                isCustom: false,
                capabilities: null,
              }
            : { slug: "gpt-5.4", name: "GPT", isCustom: false, capabilities: null },
        ],
        slashCommands: [],
        skills: [],
        // The project folder's own provider config adds a model the machine catalog lacks.
        workspaceSnapshots:
          driver === "codex"
            ? [
                {
                  cwd: "/projects/client-target",
                  checkedAt: "2026-01-01T00:00:00Z",
                  slashCommands: [],
                  skills: [],
                  models: [
                    { slug: "gpt-5.4", name: "GPT", isCustom: false, capabilities: null },
                    { slug: "folder-local", name: "Local", isCustom: false, capabilities: null },
                  ],
                },
              ]
            : [],
      }));
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "auto",
        launched,
        providers,
      });
      const launchWith = (instanceId: string, model: string) =>
        call("ahrena_thread_launch", {
          title: "Fix",
          projectId,
          modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model },
        }).pipe(Effect.map((result) => result.at(-1)?.result));

      for (const [instanceId, model] of [
        ["claudeAgent", "claude-unadvertised"],
        ["codex", "opus"],
      ] as const) {
        expect(yield* launchWith(instanceId, model)).toMatchObject({
          code: "model_unavailable",
          message: expect.stringContaining(
            `Model ${model} is not advertised by provider ${instanceId}. Advertised models: `,
          ),
        });
      }
      expect(launched).toHaveLength(0);

      expect(yield* launchWith("claudeAgent", "Opus")).toMatchObject({
        modelSelection: { instanceId: "claudeAgent", model: "Opus" },
      });
      expect(yield* launchWith("codex", "folder-local")).toMatchObject({
        modelSelection: { instanceId: "codex", model: "folder-local" },
      });
      expect(launched).toHaveLength(2);
    }),
  ),
);

it.effect("only a full-access client may pick the agent's own mode at launch", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const agent = ProviderInstanceId.make("acp-agent");
      const launchAs = (runtimeModeCeiling: "approval-required" | "full-access") =>
        Effect.gen(function* () {
          const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
          const { projectId, call } = yield* clientLaunchHarness({
            runtimeModeCeiling,
            launched,
            providers: [
              {
                instanceId: agent,
                driver: ProviderDriverKind.make("acpRegistry"),
                enabled: true,
                installed: true,
                status: "ready",
                version: null,
                auth: { status: "authenticated" },
                checkedAt: "2026-01-01T00:00:00Z",
                models: [
                  {
                    slug: "default",
                    name: "Default",
                    isCustom: false,
                    capabilities: {
                      optionDescriptors: [
                        {
                          id: "_t3/session-mode",
                          label: "Mode",
                          type: "select",
                          options: [
                            { id: "default", label: "Default" },
                            { id: "yolo", label: "YOLO" },
                          ],
                          currentValue: "default",
                        },
                      ],
                    },
                  },
                ],
                slashCommands: [],
                skills: [],
              },
            ],
          });
          const result = yield* call("ahrena_thread_launch", {
            projectId,
            title: "Fix",
            message: "Fix the bug",
            modelSelection: {
              instanceId: agent,
              model: "default",
              options: [{ id: "_t3/session-mode", value: "yolo" }],
            },
          }).pipe(Effect.map((collected) => collected.at(-1)?.result));
          return { result, launched };
        });

      const supervised = yield* launchAs("approval-required");
      expect(supervised.result).toMatchObject({ code: "runtime_mode_escalation_denied" });
      expect(supervised.launched).toHaveLength(0);

      const fullAccess = yield* launchAs("full-access");
      expect(fullAccess.launched.map((launch) => launch.modelSelection.options)).toEqual([
        [{ id: "_t3/session-mode", value: "yolo" }],
      ]);
    }),
  ),
);

it.effect("a launch retried with the same clientRequestId replays the first one", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "auto",
        launched,
      });
      const launch = (clientRequestId: string | undefined) =>
        call("ahrena_thread_launch", {
          title: "Fix",
          projectId,
          message: "Fix the bug",
          ...(clientRequestId === undefined ? {} : { clientRequestId }),
        });

      yield* launch("fix-1");
      yield* launch("fix-1");
      yield* launch("fix-2");
      yield* launch(undefined);
      yield* launch(undefined);
      const ids = launched.map((input) => [input.commandId, input.threadId]);
      // The same key sends the same command and thread ids, which the launch
      // service replays instead of starting a second thread.
      expect(ids[0]).toEqual(ids[1]);
      expect(ids[0]?.[0]).toMatch(/^mcp:launch:[0-9a-f]{64}$/);
      expect(ids[2]).not.toEqual(ids[0]);
      // Without a key every launch is new.
      expect(ids[3]).not.toEqual(ids[4]);
    }),
  ),
);

it.effect("a launch binds only an existing checkout that is one of the project's worktrees", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    // Git registers resolved paths, and a launch keeps the registered one.
    const root = yield* fileSystem.realPath(
      yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-launch-worktree-" }),
    );
    const repo = path.join(root, "repo");
    const worktree = path.join(root, "feature");
    const outside = path.join(root, "outside");
    const alias = path.join(root, "alias");
    yield* fileSystem.makeDirectory(repo);
    yield* fileSystem.makeDirectory(outside);

    const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
    const { projectId, modelSelection, built, call } = yield* clientLaunchHarness({
      runtimeModeCeiling: "auto",
      launched,
      workspaceRoot: repo,
      linked: true,
      importThread: (input) => {
        expect(input.worktreePath).toBe(worktree);
        return Effect.succeed({
          threadId: ThreadId.make("thread:import:test"),
          projectId: input.projectId,
          created: true,
          runId: null,
        });
      },
    });
    const git = yield* GitVcsDriver.GitVcsDriver.pipe(Effect.provideContext(built));
    for (const args of [
      ["init", "-b", "main"],
      ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
      ["worktree", "add", "-b", "feature", worktree],
    ]) {
      yield* git.execute({ operation: "test.setupRepo", cwd: repo, args });
    }
    const launchInto = (worktreePath: string, clientRequestId?: string) =>
      call("ahrena_thread_launch", {
        title: "Fix",
        projectId,
        ...(clientRequestId === undefined ? {} : { clientRequestId }),
        workspaceStrategy: { type: "existing_worktree", worktreePath },
      });

    expect((yield* launchInto(worktree, "existing-checkout")).at(-1)?.result).toMatchObject({
      projectId,
    });
    expect((yield* launchInto(outside, "existing-checkout")).at(-1)?.result).toMatchObject({
      code: "invalid_request",
    });
    expect((yield* launchInto(repo)).at(-1)?.result).toMatchObject({ projectId });
    for (const elsewhere of [outside, path.join(worktree, "..", "outside"), "/"]) {
      expect((yield* launchInto(elsewhere)).at(-1)?.result).toMatchObject({
        code: "invalid_request",
      });
    }
    // The thread keeps the registered worktree path when launched through a link to it.
    yield* Effect.promise(() => NodeFSP.symlink(worktree, alias, "junction"));
    expect((yield* launchInto(alias)).at(-1)?.result).toMatchObject({ projectId });
    expect(launched.map((launch) => launch.workspaceStrategy)).toEqual([
      { type: "existing_worktree", worktreePath: worktree },
      { type: "existing_worktree", worktreePath: repo },
      { type: "existing_worktree", worktreePath: worktree },
    ]);

    const imported = yield* call("ahrena_thread_import", {
      source: {
        environmentId: EnvironmentId.make("elsewhere"),
        threadId: ThreadId.make("thread-there"),
        handoffId: "handoff-alias",
      },
      projectId,
      title: "Moved",
      modelSelection,
      messages: [],
      worktreePath: alias,
    });
    expect(imported.at(-1)?.result).toMatchObject({ projectId, created: true });

    yield* fileSystem.remove(worktree, { recursive: true });
    yield* fileSystem.makeDirectory(worktree);
    expect((yield* launchInto(worktree)).at(-1)?.result).toMatchObject({
      code: "invalid_request",
    });
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a launch into a new worktree creates nothing when its base ref has no commit", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "auto",
        launched,
        checkWorktreeBase: ({ projectId, workspaceStrategy }) =>
          workspaceStrategy.type !== "worktree"
            ? Effect.void
            : workspaceStrategy.baseRef === "ahrena-code/renamed"
              ? Effect.fail(
                  new ThreadLaunch.ThreadLaunchBaseRefError({
                    projectId,
                    projectTitle: "Client target",
                    workspaceRoot: "/projects/client-target",
                    baseRef: workspaceStrategy.baseRef,
                  }),
                )
              : workspaceStrategy.branch === "feature/taken"
                ? Effect.fail(
                    new ThreadLaunch.ThreadLaunchBranchExistsError({
                      projectId,
                      projectTitle: "Client target",
                      branch: workspaceStrategy.branch,
                    }),
                  )
                : Effect.void,
      });
      const launchFrom = (baseRef: string, branch?: string) =>
        call("ahrena_thread_launch", {
          title: "Fix",
          projectId,
          workspaceStrategy: {
            type: "worktree",
            baseRef,
            ...(branch === undefined ? {} : { branch }),
            startFromOrigin: false,
          },
        });

      const refused = (yield* launchFrom("ahrena-code/renamed")).at(-1)?.result;
      expect(refused).toMatchObject({
        code: "invalid_request",
        message: expect.stringContaining(
          'Base ref "ahrena-code/renamed" does not resolve to a commit in project "Client target" (/projects/client-target). No thread was created. Pass a branch, tag, or commit that exists there',
        ),
      });
      expect((yield* launchFrom("main", "feature/taken")).at(-1)?.result).toMatchObject({
        code: "invalid_request",
        message:
          'Branch "feature/taken" already exists in project "Client target". No thread was created. Pass a branch name that does not exist yet, or omit branch to get a generated name.',
      });
      expect(launched).toHaveLength(0);

      expect((yield* launchFrom("main")).at(-1)?.result).toMatchObject({ projectId });
      expect(launched).toHaveLength(1);
    }),
  ),
);

it.effect("a launch that omits its workspace follows the new-threads-in-a-worktree default", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    for (const source of ["setting", "ahrena.json", "t3.json"] as const) {
      const repo = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-launch-env-mode-" });
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, built, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "auto",
        launched,
        workspaceRoot: repo,
        ...(source === "setting" ? { defaultThreadEnvMode: "worktree" as const } : {}),
      });
      const git = yield* GitVcsDriver.GitVcsDriver.pipe(Effect.provideContext(built));
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
      ]) {
        yield* git.execute({ operation: "test.setupRepo", cwd: repo, args });
      }
      if (source !== "setting")
        yield* fileSystem.writeFileString(
          `${repo}/${source}`,
          JSON.stringify({ defaultThreadEnvMode: "worktree" }),
        );
      for (const workspaceStrategy of [undefined, { type: "root" as const }]) {
        yield* call("ahrena_thread_launch", {
          title: "Fix",
          projectId,
          ...(workspaceStrategy === undefined ? {} : { workspaceStrategy }),
        });
      }

      expect(
        launched.map((launch) => launch.workspaceStrategy.type),
        source,
      ).toEqual(["worktree", "root"]);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a defaulted worktree launch stays shared only when Git says HEAD has no commit", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const commitArgs = ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty"];
    for (const [checkout, expected] of [
      ["not a repository", "root"],
      ["no commit yet", "root"],
      ["branch tip object missing", "worktree"],
      ["git refuses the repository", "refused"],
    ] as const) {
      const repo = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-launch-head-" });
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, built, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "auto",
        launched,
        workspaceRoot: repo,
        defaultThreadEnvMode: "worktree",
      });
      const git = yield* GitVcsDriver.GitVcsDriver.pipe(Effect.provideContext(built));
      if (checkout !== "not a repository")
        yield* git.execute({
          operation: "test.setupRepo",
          cwd: repo,
          args: ["init", "-b", "main"],
        });
      if (checkout === "branch tip object missing")
        yield* fileSystem.writeFileString(`${repo}/.git/refs/heads/main`, `${"1".repeat(40)}\n`);
      if (checkout === "git refuses the repository") {
        yield* git.execute({
          operation: "test.setupRepo",
          cwd: repo,
          args: [...commitArgs, "-m", "init"],
        });
        // Git quotes the broken file's path in its refusal; that path must not read as "not a repository".
        yield* fileSystem.writeFileString(`${repo}/not a git repository`, "[core\n");
        yield* fileSystem.writeFileString(
          `${repo}/.git/config`,
          `[include]\n\tpath = ${repo}/not a git repository\n`,
        );
      }
      const result = (yield* call("ahrena_thread_launch", { title: "Fix", projectId })).at(
        -1,
      )?.result;

      if (expected === "refused") {
        expect(result, checkout).toMatchObject({ code: "orchestration_error" });
        expect(launched, checkout).toHaveLength(0);
      } else {
        expect(
          launched.map((launch) => launch.workspaceStrategy.type),
          checkout,
        ).toEqual([expected]);
      }
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("a client that is not a linked environment cannot import a thread", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { projectId, modelSelection, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched: [],
      });
      const result = yield* call("ahrena_thread_import", {
        source: {
          environmentId: EnvironmentId.make("elsewhere"),
          threadId: ThreadId.make("thread-there"),
          handoffId: "handoff-1",
        },
        projectId,
        title: "Moved",
        modelSelection,
        messages: [],
      });
      expect(result.at(-1)?.result).toMatchObject({ code: "capability_denied" });
    }),
  ),
);

it.effect("a client launches with the fallback for an exhausted default", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: ThreadLaunch.ThreadLaunchInput[] = [];
      const fallbackModel = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.1-sol" };
      const providers: ServerProvider[] = ["claudeAgent", "codex"].map((driver) => ({
        instanceId: ProviderInstanceId.make(driver),
        driver: ProviderDriverKind.make(driver),
        enabled: true,
        installed: true,
        status: "ready",
        version: null,
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00Z",
        models: [],
        slashCommands: [],
        skills: [],
        ...(driver === "claudeAgent"
          ? {
              usageLimits: {
                checkedAt: "2026-01-01T00:00:00Z",
                windows: [{ id: "session", kind: "session", label: "Session", usedPercent: 100 }],
              },
            }
          : {}),
      }));
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched,
        fallbackModel,
        providers,
      });
      const result = yield* call("ahrena_thread_launch", {
        projectId,
        title: "Fallback",
      });
      expect(result.at(-1)?.result).toMatchObject({
        modelSelection: fallbackModel,
      });
      expect(launched[0]?.modelSelection).toEqual(fallbackModel);
    }),
  ),
);

it.effect("an agent cannot delete the built-in scratch project, even with force", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const deleted: Array<ProjectId> = [];
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched: [],
        isScratchProject: (id) => id === ProjectId.make("project:client-target"),
        onDeleteProject: (id) => {
          deleted.push(id);
        },
      });

      const refused = yield* call("ahrena_project_delete", { projectId, force: true });

      expect(deleted).toEqual([]);
      expect(refused.at(-1)?.result).toMatchObject({
        code: "invalid_request",
        message: expect.stringMatching(/scratch|no project/i),
      });
    }),
  ),
);

it.effect("a project read reports the automatic pull that Settings applies", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        defaultAutoPull: true,
        launched: [],
      });

      const result = yield* call("ahrena_project_read", { projectId });

      expect(result.at(-1)?.result).toMatchObject({ id: projectId, autoPull: true });
    }),
  ),
);

it.effect(
  "#282/AC-2 a launch keeps the canonical role it names, and a fenced link stays fenced",
  () =>
    Effect.gen(function* () {
      const role = {
        id: "ahrena-engineering-backend:apollo" as const,
        revision: FRAMEWORK_REVISION,
      };
      const launchRole = Effect.fn("test.launchRole")(function* (
        params: {
          readonly agentSelection?: unknown;
          readonly runtimeMode?: RuntimeMode;
          readonly instanceId?: ProviderInstanceId;
          readonly environmentId?: EnvironmentId;
        },
        providers: readonly ServerProvider[] = [],
        peerForwarding?: Partial<PeerForwarding.PeerForwarding["Service"]>,
      ) {
        const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const { projectId, modelSelection, call } = yield* clientLaunchHarness({
              runtimeModeCeiling: "auto-accept-edits",
              linked: params.environmentId === undefined,
              launched,
              providers,
              ...(peerForwarding === undefined ? {} : { peerForwarding }),
            });
            const result = yield* call("ahrena_thread_launch", {
              projectId,
              title: "Build the API layer",
              modelSelection:
                params.instanceId === undefined
                  ? modelSelection
                  : { instanceId: params.instanceId, model: "any" },
              ...(params.agentSelection === undefined
                ? {}
                : { agentSelection: params.agentSelection }),
              ...(params.runtimeMode === undefined ? {} : { runtimeMode: params.runtimeMode }),
              ...(params.environmentId === undefined
                ? {}
                : { environmentId: params.environmentId }),
            } as never);
            return { result: result.at(-1)?.result, launched };
          }),
        );
      });

      // The role reaches the thread, and the link's fence and ceiling are untouched by it.
      const withRole = yield* launchRole({ agentSelection: role });
      expect(withRole.launched).toHaveLength(1);
      expect(withRole.launched[0]).toMatchObject({
        agentSelection: role,
        runtimeMode: "auto-accept-edits",
        linkOrigin: { sessionId: "session-1" },
      });
      expect(withRole.launched[0]?.toolOverrides).toBeUndefined();
      const broader = yield* launchRole({ agentSelection: role, runtimeMode: "full-access" });
      expect(broader.result).toMatchObject({ code: "runtime_mode_escalation_denied" });
      expect(broader.launched).toHaveLength(0);

      // Ahrena Auto is never launched remotely: only a framework specialist.
      const autoLaunch = yield* launchRole({
        agentSelection: { id: AHRENA_AUTO_ID, revision: FRAMEWORK_REVISION },
      });
      // The schema refuses it before the handler runs.
      expect(autoLaunch.result).not.toHaveProperty("threadId");
      expect(autoLaunch.launched).toHaveLength(0);

      // A provider without canonical roles refuses before any thread exists.
      const replay = ProviderInstanceId.make("dev-replay");
      const unsupported = yield* launchRole({ agentSelection: role, instanceId: replay }, [
        {
          instanceId: replay,
          driver: ProviderDriverKind.make("devReplay"),
          enabled: true,
          installed: true,
          status: "ready",
          version: null,
          auth: { status: "authenticated" },
          checkedAt: "2026-01-01T00:00:00Z",
          models: [{ slug: "any", name: "any", isCustom: false, capabilities: null }],
          slashCommands: [],
          skills: [],
        },
      ]);
      expect(unsupported.result).toMatchObject({ code: "invalid_request" });
      expect(unsupported.launched).toHaveLength(0);

      // A launch for a linked environment that predates canonical roles is refused here, and
      // never forwarded: that server would drop the role and start the thread without it.
      const box = EnvironmentId.make("environment-box");
      const peerAdvertising = (features: Record<string, unknown>) => {
        const forwarded: Array<string> = [];
        return {
          forwarded,
          peerForwarding: {
            call: (_scope: unknown, tool: { readonly name: string }) => {
              forwarded.push(tool.name);
              return Effect.succeed(
                tool.name === "orchestrator_capabilities"
                  ? { features }
                  : {
                      threadId: "thread:remote",
                      link: "",
                      projectId: "project:remote",
                      modelSelection: { instanceId: "claudeAgent", model: "claude-opus" },
                      runId: null,
                      status: null,
                    },
              ) as never;
            },
            links: () =>
              Effect.succeed({
                environmentId: EnvironmentId.make("environment"),
                links: [{ environmentId: box, label: "Box" }],
                notListed: "",
              } as never),
          },
        };
      };
      const older = peerAdvertising({});
      const toOlder = yield* launchRole(
        { agentSelection: role, environmentId: box },
        [],
        older.peerForwarding,
      );
      expect(toOlder.result).toMatchObject({ code: "invalid_request" });
      expect(older.forwarded).not.toContain("ahrena_thread_launch");
      expect(toOlder.launched).toHaveLength(0);

      // One that advertises the framework revision gets the launch as before.
      const current = peerAdvertising({ canonicalRoleRevisions: [FRAMEWORK_REVISION] });
      yield* launchRole({ agentSelection: role, environmentId: box }, [], current.peerForwarding);
      expect(current.forwarded).toContain("ahrena_thread_launch");
    }),
);

it("#777/AC-1 exposes only typed project memory operations without authority fields", () => {
  const tools = ProjectToolkit.tools;
  expect(
    Object.keys(tools)
      .filter((name) => name.startsWith("ahrena_memory_"))
      .sort(),
  ).toEqual([
    "ahrena_memory_claude_revoke",
    "ahrena_memory_claude_sources",
    "ahrena_memory_create",
    "ahrena_memory_delete",
    "ahrena_memory_edit",
    "ahrena_memory_history",
    "ahrena_memory_propose",
    "ahrena_memory_read",
    "ahrena_memory_search",
  ]);
  expect(Object.keys(tools.ahrena_memory_delete.parametersSchema.fields)).toEqual([
    "path",
    "revision",
    "layer",
  ]);
  expect(Object.keys(tools.ahrena_memory_propose.parametersSchema.fields)).toEqual([
    "path",
    "body",
    "layer",
  ]);
});

it("#1206/AC-4 offers Claude Code memory listing and revoke, and no tool that confirms", () => {
  const tools = ProjectToolkit.tools;
  const sources = tools.ahrena_memory_claude_sources.parametersSchema as { fields?: object };
  expect(Object.keys(sources.fields ?? {})).toEqual([]);
  expect(Object.keys(tools.ahrena_memory_claude_revoke.parametersSchema.fields)).toEqual([
    "grantId",
  ]);
  const confirming = Object.values(tools).filter((tool) => {
    const fields = Object.keys(
      (tool.parametersSchema as { fields?: Record<string, unknown> }).fields ?? {},
    );
    return fields.includes("digest") || fields.includes("activate");
  });
  expect(confirming).toEqual([]);
});

it.effect("#777/AC-1 a full-access client without a thread cannot read or propose memory", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched: [],
      });
      const path = "notes/example.md";
      for (const result of [
        yield* call("ahrena_memory_read", { path }),
        yield* call("ahrena_memory_propose", {}),
        yield* call("ahrena_memory_propose", { path, body: "example" }),
      ])
        expect(result.at(-1)?.result).toMatchObject({ code: "thread_credential_required" });
    }),
  ),
);

it.effect(
  "#818/AC-2 #818/AC-3 #818/AC-7 an Athena launches another Athena only on the operator's order",
  () =>
    Effect.gen(function* () {
      const driver = "codex";
      const model = "gpt-5.4";
      const athena = {
        id: "ahrena-engineering-development:athena",
        revision: FRAMEWORK_REVISION,
      } as const;
      const box = EnvironmentId.make("environment-box");
      const features = { records: true };
      const launchFrom = Effect.fn("test.launchFrom")(function* (
        text: string,
        params: Record<string, unknown>,
      ) {
        const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
        const forwarded: Array<string> = [];
        const sent: Array<Record<string, unknown>> = [];
        const callerId = ThreadId.make("thread:athena-caller");
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const { projectId, call } = yield* clientLaunchHarness({
              runtimeModeCeiling: "full-access",
              launched,
              callerThread: {
                ...liveThreadShell(callerId),
                modelSelection: { instanceId: ProviderInstanceId.make(driver), model },
                providerInstanceId: ProviderInstanceId.make(driver),
                agentSelection: athena,
              },
              callerRecords: {
                runs: [{ id: "run:caller", ordinal: 1, status: "running", userMessageId: "m:1" }],
                messages: [
                  { id: "m:1", role: "user", createdBy: "user", creationSource: "web", text },
                ],
              },
              peerForwarding: {
                call: (
                  _scope: unknown,
                  tool: { readonly name: string },
                  _environmentId: unknown,
                  args: unknown,
                ) => {
                  forwarded.push(tool.name);
                  if (tool.name === "ahrena_thread_launch") {
                    sent.push(args as Record<string, unknown>);
                    return Effect.succeed({
                      threadId: ThreadId.make("thread:there"),
                      projectId: (args as { projectId: ProjectId }).projectId,
                      modelSelection: { instanceId: ProviderInstanceId.make(driver), model },
                      runId: null,
                      status: null,
                    }) as never;
                  }
                  return Effect.succeed({
                    features: {
                      canonicalRoleRevisions: [FRAMEWORK_REVISION],
                      recordsSelfDelegationOrder: features.records,
                    },
                  }) as never;
                },
                links: () => Effect.succeed({ links: [] } as never),
              },
            });
            const result = yield* call("ahrena_thread_launch", {
              projectId,
              title: "Build the API layer",
              ...params,
            } as never);
            return { result: result.at(-1)?.result, launched, forwarded, sent };
          }),
        );
      });
      const refusal = {
        code: "invalid_request",
        message: "self-delegation: athena never starts another athena; do the work in this thread",
      };

      const refused = yield* launchFrom("Athena, deliver it", { agentSelection: athena });
      expect(refused.result).toMatchObject(refusal);
      expect(refused.launched).toHaveLength(0);

      const remote = yield* launchFrom("Athena, deliver it", {
        agentSelection: athena,
        environmentId: box,
      });
      expect(remote.result).toMatchObject(refusal);
      expect(remote.forwarded).not.toContain("ahrena_thread_launch");

      const ordered = yield* launchFrom("Launch a new athena for it", { agentSelection: athena });
      expect(ordered.launched[0]?.authorizedByMessageId).toBe("m:1");

      // The thread there is the child, so the order's id travels with its launch.
      const orderedThere = yield* launchFrom("Launch a new athena for it", {
        agentSelection: athena,
        environmentId: box,
      });
      expect(orderedThere.sent).toMatchObject([{ authorizedByMessageId: "m:1" }]);

      // An agent's own claim never travels.
      const claimed = yield* launchFrom("Athena, deliver it", {
        environmentId: box,
        authorizedByMessageId: "forged",
      });
      expect(claimed.sent).toHaveLength(1);
      expect(claimed.sent[0]).not.toHaveProperty("authorizedByMessageId");
      const local = yield* launchFrom("Athena, deliver it", { authorizedByMessageId: "forged" });
      expect(local.launched[0]?.authorizedByMessageId).toBeUndefined();

      // An environment that cannot record it still takes the launch.
      features.records = false;
      const older = yield* launchFrom("Launch a new athena for it", {
        agentSelection: athena,
        environmentId: box,
      });
      expect(older.sent).toHaveLength(1);
      expect(older.sent[0]).not.toHaveProperty("authorizedByMessageId");

      // AC-6: another role, or none, needs no order.
      for (const params of [
        { agentSelection: { ...athena, id: "ahrena-engineering-backend:apollo" } },
        {},
      ]) {
        const other = yield* launchFrom("Athena, deliver it", params);
        expect(other.launched).toHaveLength(1);
        expect(other.launched[0]?.authorizedByMessageId).toBeUndefined();
      }
    }),
);

it.effect("#818/AC-3 stores the order's id on a thread a linked environment launches", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched,
        linked: true,
      });
      yield* call("ahrena_thread_launch", {
        projectId,
        title: "Build the API layer",
        authorizedByMessageId: "remote:1",
      } as never);
      expect(launched[0]?.authorizedByMessageId).toBe("remote:1");
    }),
  ),
);

it.effect(
  "#818/AC-2 #818/AC-3 a local thread a link started is guarded like any other thread",
  () =>
    Effect.gen(function* () {
      const athena = {
        id: "ahrena-engineering-development:athena",
        revision: FRAMEWORK_REVISION,
      } as const;
      const callerId = ThreadId.make("thread:athena-from-link");
      const launchFrom = Effect.fn("test.launchFromLinkStarted")(function* (text: string) {
        const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const { projectId, call } = yield* clientLaunchHarness({
              runtimeModeCeiling: "full-access",
              launched,
              callerThread: {
                ...liveThreadShell(callerId),
                agentSelection: athena,
                linkOrigin: { sessionId: "session-mac", label: "Mac", access: "full-access" },
              },
              callerRecords: {
                runs: [{ id: "run:caller", ordinal: 1, status: "running", userMessageId: "m:1" }],
                messages: [
                  { id: "m:1", role: "user", createdBy: "user", creationSource: "web", text },
                ],
              },
            });
            const result = yield* call("ahrena_thread_launch", {
              projectId,
              title: "Build the API layer",
              agentSelection: athena,
              authorizedByMessageId: "forged",
            } as never);
            return { result: result.at(-1)?.result, launched };
          }),
        );
      });

      const refused = yield* launchFrom("Athena, deliver it");
      expect(refused.result).toMatchObject({
        code: "invalid_request",
        message: "self-delegation: athena never starts another athena; do the work in this thread",
      });
      expect(refused.launched).toHaveLength(0);

      const ordered = yield* launchFrom("Launch a new athena for it");
      expect(ordered.launched[0]?.authorizedByMessageId).toBe("m:1");
    }),
);

it.effect.each(["its lineage", "its opening message"] as const)(
  "#818/AC-2 a role-less thread an Athena opened, by %s, launches no Athena",
  (link) =>
    Effect.gen(function* () {
      const athena = {
        id: "ahrena-engineering-development:athena",
        revision: FRAMEWORK_REVISION,
      } as const;
      const openerId = ThreadId.make("thread:athena-opener");
      const callerId = ThreadId.make("thread:role-less-child");
      const byLineage = link === "its lineage";
      const launchFrom = Effect.fn("test.launchFromRoleLess")(function* (text: string) {
        const launched: Array<ThreadLaunch.ThreadLaunchInput> = [];
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const shell = liveThreadShell(callerId);
            const { projectId, call } = yield* clientLaunchHarness({
              runtimeModeCeiling: "full-access",
              launched,
              openerThread: { ...liveThreadShell(openerId), agentSelection: athena },
              callerThread: byLineage
                ? { ...shell, lineage: { ...shell.lineage, parentThreadId: openerId } }
                : shell,
              callerRecords: {
                runs: [{ id: "run:caller", ordinal: 1, status: "running", userMessageId: "m:1" }],
                messages: [
                  {
                    id: "m:1",
                    role: "user",
                    createdBy: byLineage ? "user" : "agent",
                    creationSource: byLineage ? "web" : "mcp",
                    text,
                    ...(byLineage ? {} : { senderThreadId: openerId }),
                  },
                ],
              },
            });
            const result = yield* call("ahrena_thread_launch", {
              projectId,
              title: "Build the API layer",
              agentSelection: athena,
            } as never);
            return { result: result.at(-1)?.result, launched };
          }),
        );
      });

      const refused = yield* launchFrom("Athena, deliver it");
      expect(refused.result).toMatchObject({
        code: "invalid_request",
        message: "self-delegation: athena never starts another athena; do the work in this thread",
      });
      expect(refused.launched).toHaveLength(0);

      // The operator's own order in the child still allows it; an agent's words never do.
      const ordered = yield* launchFrom("Launch a new athena for it");
      expect(ordered.launched).toHaveLength(byLineage ? 1 : 0);
    }),
);

// The project's default model runs on the `claudeAgent` instance; only its driver varies.
const projectModelProvider = (driver: string): ServerProvider => ({
  instanceId: ProviderInstanceId.make("claudeAgent"),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  status: "ready",
  version: null,
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00Z",
  models: [],
  slashCommands: [],
  skills: [],
});

it.effect.each<{
  readonly name: string;
  readonly agentSettings: AgentSettings;
  readonly expected: FrameworkAgentSelection | undefined;
  readonly driver?: string;
}>([
  {
    name: "#1147/AC-5 a launch that names no role starts as Ahrena Auto, which carries the custom Auto name",
    agentSettings: { autoDisplayName: "Kleber" },
    expected: { id: AHRENA_AUTO_ID, revision: FRAMEWORK_REVISION },
  },
  {
    name: "#1147/AC-1 a launch that names no role starts as Athena when Auto is off",
    agentSettings: { frameworkAutoEnabled: false },
    expected: { id: "ahrena-engineering-development:athena", revision: FRAMEWORK_REVISION },
  },
  {
    name: "#1147/AC-5 a launch that names no role starts with none when the agent catalog is off",
    agentSettings: { frameworkAgentCatalogEnabled: false, autoDisplayName: "Kleber" },
    expected: undefined,
  },
  {
    name: "#1147/AC-1 a launch that names no role follows the project's default role",
    agentSettings: {
      frameworkAgentDefaults: {
        [ProjectId.make("project:client-target")]: {
          id: "ahrena-engineering-backend:apollo",
          revision: FRAMEWORK_REVISION,
        },
      },
    },
    expected: { id: "ahrena-engineering-backend:apollo", revision: FRAMEWORK_REVISION },
  },
  {
    name: "#1147/AC-1 a launch that names no role starts with none when the project's default is cleared",
    agentSettings: { frameworkAgentDefaults: { [ProjectId.make("project:client-target")]: null } },
    expected: undefined,
  },
  {
    name: "#1147/AC-1 a launch that names no role starts with none on a provider without Ahrena roles",
    agentSettings: {},
    driver: "devReplay",
    expected: undefined,
  },
])("$name", ({ agentSettings, expected, driver }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const launched: ThreadLaunch.ThreadLaunchInput[] = [];
      const { projectId, call } = yield* clientLaunchHarness({
        runtimeModeCeiling: "full-access",
        launched,
        agentSettings,
        providers: [projectModelProvider(driver ?? "claudeAgent")],
      });
      const result = yield* call("ahrena_thread_launch", { projectId, title: "Opened by a tool" });
      expect(result.at(-1)?.result).toHaveProperty("threadId");
      expect(launched).toHaveLength(1);
      expect(launched[0]?.agentSelection).toEqual(expected);
    }),
  ),
);

it.effect(
  "#1147/AC-3 a launch keeps the role it names, a retry keeps the first launch's, and a delegated child gets no default",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const launched: ThreadLaunch.ThreadLaunchInput[] = [];
        const { projectId, call } = yield* clientLaunchHarness({
          runtimeModeCeiling: "full-access",
          linked: true,
          launched,
          providers: [projectModelProvider("claudeAgent")],
        });
        const apollo = { id: "ahrena-engineering-backend:apollo", revision: FRAMEWORK_REVISION };
        yield* call("ahrena_thread_launch", {
          projectId,
          title: "Named role",
          agentSelection: apollo,
        } as never);
        yield* call("ahrena_thread_launch", {
          projectId,
          title: "Retried",
          clientRequestId: "r-1",
        });
        yield* call("ahrena_thread_launch", {
          projectId,
          title: "Retried",
          clientRequestId: "r-1",
        });
        yield* call("ahrena_thread_launch", {
          projectId,
          title: "Delegated child",
          delegatedFrom: {
            environmentId: EnvironmentId.make("environment-parent"),
            threadId: ThreadId.make("thread-parent"),
            title: "Parent",
          },
        });

        expect(launched.map((launch) => launch.agentSelection)).toEqual([
          apollo,
          { id: AHRENA_AUTO_ID, revision: FRAMEWORK_REVISION },
          // The retry replays the accepted command, which holds the role it started with.
          undefined,
          undefined,
        ]);
      }),
    ),
);
