import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  GitCommandError,
  MessageId,
  type NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderTurnId,
  ThreadId,
  type OrchestrationV2ProviderFailure,
  type ServerProvider,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { ClaudeProviderCapabilities } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const driver = ProviderDriverKind.make("claudeAgent");
const instanceId = ProviderInstanceId.make("claudeAgent");
const modelSelection = { instanceId, model: "claude-test" };
const provider: ServerProvider = {
  instanceId,
  driver,
  enabled: true,
  installed: true,
  version: "test",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-06-17T00:00:00.000Z",
  models: [
    {
      slug: modelSelection.model,
      name: modelSelection.model,
      isCustom: false,
      capabilities: null,
    },
  ],
  slashCommands: [],
  skills: [],
};
const TASK = "Review the change";
const parentThreadId = ThreadId.make("thread:birth-retry-parent");
const scope: McpInvocationScope = {
  environmentId: EnvironmentId.make("environment:birth-retry"),
  requestNamespace: "provider-session:birth-retry",
  thread: {
    threadId: parentThreadId,
    providerSessionId: "provider-session:birth-retry",
    providerInstanceId: instanceId,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

type ParentWorkspace = "scratch" | "scratch-subfolder" | "folder" | "repository";

interface CoordinatorOptions {
  readonly workspace: ParentWorkspace;
  /** How many of the first worktree setups fail. */
  readonly failingSetups?: number;
  /** Git answers every worktree request with a base ref it cannot find. */
  readonly missingBaseRef?: boolean;
}

const createParentProject = Effect.fn("test.createParentProject")(function* (
  workspace: ParentWorkspace,
  cwd: string,
) {
  const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
  if (workspace === "scratch") {
    const { projectId } = yield* folders.ensureScratchProject;
    const projectRoot = Option.getOrThrow(yield* folders.scratchRoot);
    const folder = yield* folders.folderForThread({
      projectId,
      threadId: parentThreadId,
      text: "Coordinator",
    });
    return { projectId, projectRoot, parentFolder: Option.getOrThrow(folder) };
  }
  const projectId = ProjectId.make("project:birth-retry");
  const projects = yield* ProjectService.ProjectService;
  let projectRoot = cwd;
  if (workspace === "folder") {
    const fileSystem = yield* FileSystem.FileSystem;
    projectRoot = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-birth-retry-plain-" });
  } else if (workspace === "scratch-subfolder") {
    // A project of its own on a folder inside the Scratch root, which is not Scratch itself.
    const fileSystem = yield* FileSystem.FileSystem;
    yield* folders.ensureScratchProject;
    projectRoot = `${Option.getOrThrow(yield* folders.scratchRoot)}/plain-project`;
    yield* fileSystem.makeDirectory(projectRoot, { recursive: true });
  } else {
    const git = yield* GitVcsDriver.GitVcsDriver;
    const author = ["-c", "user.name=t", "-c", "user.email=t@example.test"];
    for (const args of [
      ["init", "--initial-branch=main"],
      [...author, "commit", "--allow-empty", "-m", "init"],
    ]) {
      yield* git.execute({ operation: "test.init", cwd, args });
    }
  }
  yield* projects.create({
    commandId: CommandId.make("create-project"),
    projectId,
    title: "Birth retry",
    workspaceRoot: projectRoot,
  });
  return { projectId, projectRoot, parentFolder: projectRoot };
});

/** A coordinator with a running turn, on the real orchestrator and launch service. */
const makeCoordinator = Effect.fn("test.makeCoordinator")(function* (
  workspace: ParentWorkspace,
  cwd: string,
  turns: Array<McpToolkitSupport.ScriptedStartedTurn>,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
  const service = yield* OrchestratorMcpService.OrchestratorMcpService;
  const threadLaunch = yield* ThreadLaunch.ThreadLaunchService;
  const { projectId, projectRoot, parentFolder } = yield* createParentProject(workspace, cwd);

  const projection = (threadId: ThreadId) => orchestrator.getThreadProjection(threadId);
  /** Runs queued effects on each stored event until `check` holds. */
  const until = <E, R>(check: Effect.Effect<boolean, E, R>) =>
    orchestrator.streamStoredEventsFrom({ afterSequence: 0 }).pipe(
      Stream.mapEffect(() => Effect.andThen(worker.drain(), check)),
      Stream.filter((holds) => holds),
      Stream.runHead,
      Effect.timeout("20 seconds"),
    );

  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create-parent"),
    threadId: parentThreadId,
    projectId,
    title: "Parent",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: workspace === "repository" ? "main" : null,
    worktreePath: parentFolder,
    createdBy: "user",
    creationSource: "web",
  });
  yield* orchestrator.dispatch({
    type: "message.dispatch",
    commandId: CommandId.make("start-parent"),
    threadId: parentThreadId,
    messageId: MessageId.make("message:start-parent"),
    text: "Delegate a review",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "user",
    creationSource: "web",
  });
  yield* until(Effect.sync(() => turns.length === 1));

  const task = projection(parentThreadId).pipe(Effect.map((parent) => parent.subagents[0]));
  const childTurns = () => turns.filter((entry) => entry.turn.threadId !== parentThreadId);
  const endTurn = Effect.fn("test.endTurn")(function* (
    entry: McpToolkitSupport.ScriptedStartedTurn,
    failure: OrchestrationV2ProviderFailure | null,
  ) {
    const now = yield* DateTime.now;
    const providerThreadId = entry.turn.providerThread.id;
    const providerTurnId = ProviderTurnId.make(`provider-turn:${entry.turn.attemptId}`);
    const terminal = {
      type: "turn.terminal",
      driver,
      providerThreadId,
      providerTurnId,
      runOrdinal: entry.turn.runOrdinal,
      threadDisposition: "reusable",
    } as const;
    const events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent> = [
      {
        type: "provider_turn.updated",
        driver,
        providerTurn: {
          id: providerTurnId,
          providerThreadId,
          nodeId: entry.turn.rootNodeId,
          runAttemptId: entry.turn.attemptId,
          nativeTurnRef: null,
          ordinal: entry.turn.providerTurnOrdinal,
          status: failure === null ? "completed" : "failed",
          startedAt: now,
          completedAt: now,
        },
      },
      failure === null
        ? { ...terminal, status: "completed", failure: null }
        : { ...terminal, status: "failed", failure, failureItemOrdinal: 1 },
    ];
    for (const event of events) yield* Queue.offer(entry.events, event);
  });

  return {
    projectRoot,
    parentFolder,
    orchestrator,
    threadLaunch,
    projection,
    until,
    task,
    taskIs: (status: string) => task.pipe(Effect.map((current) => current?.status === status)),
    childTurns,
    childTurnCount: (count: number) => Effect.sync(() => childTurns().length === count),
    endTurn,
    delegate: service.delegateTask(scope, { title: TASK, task: TASK, isolation: "worktree" }),
    taskStatus: (taskId: NodeId) => service.taskStatus(scope, taskId),
  };
});

type Coordinator = Effect.Success<ReturnType<typeof makeCoordinator>>;

const withCoordinator = <A, E, R>(
  options: CoordinatorOptions,
  run: (
    coordinator: Coordinator,
    calls: { readonly setups: ReadonlyArray<string>; readonly worktreeAttempts: () => number },
  ) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cwd = yield* checkpointWorkspace("delegation-birth-retry");
      const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
      const setups: Array<string> = [];
      const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
        instanceId,
        driver,
        model: modelSelection.model,
        cwd,
        capabilities: ClaudeProviderCapabilities,
        turns,
      });
      const layerSetupRunner = Layer.succeed(
        ProjectSetupScriptRunner.ProjectSetupScriptRunner,
        ProjectSetupScriptRunner.ProjectSetupScriptRunner.of({
          runForThread: (input) =>
            Effect.suspend(() => {
              setups.push(input.threadId);
              return setups.length <= (options.failingSetups ?? 0)
                ? Effect.die(new Error(`setup boom ${setups.length}`))
                : Effect.succeed({ status: "no-script" as const });
            }),
        }),
      );
      let worktreeAttempts = 0;
      const layerGit = Layer.effect(
        GitWorkflow.GitWorkflowService,
        Effect.map(GitWorkflow.GitWorkflowService, (real) =>
          GitWorkflow.GitWorkflowService.of({
            ...real,
            createWorktree: (input, createOptions) =>
              Effect.suspend(() => {
                worktreeAttempts += 1;
                return options.missingBaseRef === true
                  ? Effect.fail(
                      new GitCommandError({
                        operation: "test.createWorktree",
                        command: "git worktree add",
                        cwd: input.cwd,
                        reason: "ref_not_found",
                        detail: "invalid reference",
                      }),
                    )
                  : real.createWorktree(input, createOptions);
              }),
          }),
        ),
      );
      const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
        prefix: "t3-birth-retry-",
        name: "delegation-birth-retry",
        adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
        providerRegistry: ProviderRegistryMock.layer([provider]),
        environmentDescriptor: descriptorOf(
          EnvironmentId.make("environment:birth-retry"),
          "Birth Retry",
        ),
      });
      const layerLaunch = Layer.fresh(ThreadLaunch.layer).pipe(
        Layer.provide(Layer.mergeAll(layerSetupRunner, layerGit)),
      );
      const layerTest = OrchestratorMcpService.layer.pipe(
        Layer.provideMerge(layerLaunch.pipe(Layer.provideMerge(layerBase))),
        Layer.fresh,
      );
      return yield* makeCoordinator(options.workspace, cwd, turns).pipe(
        Effect.flatMap((coordinator) =>
          run(coordinator, { setups, worktreeAttempts: () => worktreeAttempts }),
        ),
        Effect.provide(layerTest),
      );
    }),
  ).pipe(Effect.provide(NodeServices.layer));

const failure = (
  message: string,
  failureClass: "provider_error" | "validation_error" | "permission_error",
) =>
  makeProviderFailure({
    cause: new Error(message),
    message,
    class: failureClass,
    retryable: failureClass === "provider_error",
  });

describe("delegated task birth", () => {
  it.live("#607/AC-1 a Scratch coordinator's worktree child starts in its own folder", () =>
    withCoordinator({ workspace: "scratch" }, (c) =>
      Effect.gen(function* () {
        yield* c.delegate;
        const childSettled = c.task.pipe(
          Effect.map((task) => c.childTurns().length === 1 || task?.status === "failed"),
        );
        yield* c.until(childSettled);
        const task = (yield* c.task)!;
        assert.equal(task.status, "running", task.result ?? undefined);
        const child = (yield* c.projection(task.childThreadId!)).thread;
        assert.isNotNull(child.worktreePath);
        assert.notEqual(child.worktreePath, c.parentFolder);
        assert.isTrue(child.worktreePath!.startsWith(`${c.projectRoot}/`), child.worktreePath!);
      }),
    ),
  );

  it.live.each(["folder", "scratch-subfolder"] as const)(
    "#607/AC-1 #607/AC-5 a %s project that is not a repository is refused at once",
    (workspace) =>
      withCoordinator({ workspace }, (c) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(c.delegate);
          assert.include(error.message, c.projectRoot);
          assert.include(error.message, "is not a Git repository");
          assert.include(error.message, 'isolation "shared"');
          assert.isUndefined(yield* c.task);
        }),
      ),
  );

  it.live("#607/AC-2 a workspace preparation that fails once is retried in silence", () =>
    withCoordinator({ workspace: "repository", failingSetups: 1 }, (c, { setups }) =>
      Effect.gen(function* () {
        yield* c.delegate;
        yield* c.until(
          c.childTurnCount(1).pipe(Effect.zipWith(c.taskIs("failed"), (a, b) => a || b)),
        );
        const task = (yield* c.task)!;
        assert.equal(task.status, "running", task.result ?? undefined);
        assert.lengthOf(setups, 2);
        yield* c.endTurn(c.childTurns()[0]!, null);
        yield* c.until(c.taskIs("completed"));
      }),
    ),
  );

  it.live("#607/AC-4 a preparation that fails twice reports one failure with both causes", () =>
    withCoordinator({ workspace: "repository", failingSetups: 2 }, (c, { setups }) =>
      Effect.gen(function* () {
        yield* c.delegate;
        yield* c.until(c.taskIs("failed"));
        const task = (yield* c.task)!;
        assert.include(task.result, "setup boom 1");
        assert.include(task.result, "setup boom 2");
        assert.lengthOf(setups, 2);
        assert.lengthOf(c.childTurns(), 0);
      }),
    ),
  );

  // The check delegate_task makes is skipped, so preparation itself meets the failure.
  it.live.each([
    {
      name: "a missing base ref",
      options: { workspace: "repository", missingBaseRef: true },
      cause: 'Base ref "main" does not resolve',
      attempts: 1,
    },
    {
      name: "a folder that is not a repository",
      options: { workspace: "folder" },
      cause: "is not a Git repository",
      attempts: 0,
    },
    {
      name: "a disabled provider",
      options: { workspace: "repository" },
      cause: "is disabled",
      attempts: 1,
      disableProvider: true,
    },
  ] as const)(
    "#607/AC-5 $name is reported at once, without a second attempt",
    ({ options, cause, attempts, ...row }) =>
      withCoordinator(options, (c, { worktreeAttempts }) =>
        Effect.gen(function* () {
          const run = (yield* c.projection(parentThreadId)).runs[0]!;
          const commandId = CommandId.make("delegate-permanent");
          yield* c.orchestrator.dispatch({
            type: "delegated_task.request",
            commandId,
            parentThreadId,
            parentRunId: run.id,
            parentNodeId: run.rootNodeId!,
            task: TASK,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            workspaceStrategy: { type: "worktree", baseRef: "main" },
            createdBy: "agent",
            creationSource: "mcp",
          });
          const childThreadId = (yield* c.task)!.childThreadId!;
          const childRun = (yield* c.projection(childThreadId)).runs[0]!;
          if ("disableProvider" in row) {
            // Switched off after the request was accepted, before its workspace is prepared.
            const settings = yield* ServerSettings.ServerSettingsService;
            yield* settings.updateSettings({
              providerInstances: { [instanceId]: { driver, enabled: false } },
            });
          }
          yield* c.threadLaunch.prepareRun({
            commandId,
            threadId: childThreadId,
            runId: childRun.id,
          });
          yield* c.until(c.taskIs("failed"));
          const task = (yield* c.task)!;
          assert.include(task.result, cause);
          assert.notInclude(task.result, "Attempt 2");
          assert.equal(worktreeAttempts(), attempts);
          assert.lengthOf(c.childTurns(), 0);
        }),
      ),
  );

  it.live(
    "#607/AC-3 a child that fails its first turn is relaunched once with the same brief",
    () =>
      withCoordinator({ workspace: "repository" }, (c) =>
        Effect.gen(function* () {
          const { taskId } = yield* c.delegate;
          yield* c.until(c.childTurnCount(1));
          yield* c.endTurn(c.childTurns()[0]!, failure("first launch broke", "provider_error"));
          yield* c.until(
            c
              .childTurnCount(2)
              .pipe(Effect.zipWith(c.taskIs("failed"), (started, failed) => started || failed)),
          );
          assert.lengthOf(c.childTurns(), 2);
          assert.equal((yield* c.taskStatus(taskId)).status, "running");
          const [first, second] = c.childTurns();
          assert.equal(second!.turn.message.text, first!.turn.message.text);
          yield* c.endTurn(second!, null);
          yield* c.until(c.taskIs("completed"));
        }),
      ),
  );

  it.live("#607/AC-4 a relaunch that fails too reports one failure with both causes", () =>
    withCoordinator({ workspace: "repository" }, (c) =>
      Effect.gen(function* () {
        yield* c.delegate;
        yield* c.until(c.childTurnCount(1));
        yield* c.endTurn(c.childTurns()[0]!, failure("first launch broke", "provider_error"));
        yield* c.until(
          c
            .childTurnCount(2)
            .pipe(Effect.zipWith(c.taskIs("failed"), (started, failed) => started || failed)),
        );
        assert.lengthOf(c.childTurns(), 2);
        yield* c.endTurn(c.childTurns()[1]!, failure("second launch broke", "provider_error"));
        yield* c.until(c.taskIs("failed"));
        const task = (yield* c.task)!;
        assert.include(task.result, "first launch broke");
        assert.include(task.result, "second launch broke");
        assert.lengthOf(c.childTurns(), 2);
      }),
    ),
  );

  it.live.each(["validation_error", "permission_error"] as const)(
    "#607/AC-5 a first turn that fails with %s is reported at once",
    (failureClass) =>
      withCoordinator({ workspace: "repository" }, (c) =>
        Effect.gen(function* () {
          yield* c.delegate;
          yield* c.until(c.childTurnCount(1));
          yield* c.endTurn(c.childTurns()[0]!, failure("refused", failureClass));
          yield* c.until(c.taskIs("failed"));
          assert.lengthOf(c.childTurns(), 1);
        }),
      ),
  );
});
