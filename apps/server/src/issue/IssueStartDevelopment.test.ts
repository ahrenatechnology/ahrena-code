import { describe, expect, it } from "@effect/vitest";
import {
  ATHENA_FRAMEWORK_AGENT,
  CommandId,
  IssueOperationError,
  IssueTrackerKind,
  ModelSelection,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ProjectId,
  ProviderInstanceId,
  SourceControlProviderKind,
  ThreadId,
  type IssueDetail,
  type IssueStateCategory,
  type OrchestrationProjectShell,
  type ProjectId as ProjectIdType,
} from "@t3tools/contracts";
import { normalizeGitRemoteUrl } from "@t3tools/shared/git";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as OrchestratorModule from "../orchestration-v2/Orchestrator.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as IssueLinkedSessions from "./IssueLinkedSessions.ts";
import * as IssueService from "./IssueService.ts";
import * as IssueStartDevelopment from "./IssueStartDevelopment.ts";
import { composeFirstMessage } from "./startDevelopment.ts";

const GITHUB = IssueTrackerKind.make("github");
const decodeSelection = Schema.decodeSync(ModelSelection);
const selection = (model: string) => decodeSelection({ instanceId: "codex", model });

const key = { tracker: GITHUB, host: "github.com", scope: "acme/web", key: "42" } as const;
const start = (modelSelection: ModelSelection | null = selection("given")) =>
  IssueStartDevelopment.IssueStartDevelopment.pipe(
    Effect.flatMap((service) =>
      service.startDevelopment({ ...key, modelSelection, creationSource: "web" }),
    ),
  );

function project(input: {
  readonly id: string;
  readonly repository: string;
  readonly defaultModelSelection?: ModelSelection | null;
}): OrchestrationProjectShell {
  const remoteUrl = `https://github.com/${input.repository}.git`;
  return {
    id: ProjectId.make(input.id),
    title: input.id,
    workspaceRoot: `/w/${input.id}`,
    repositoryIdentity: {
      canonicalKey: normalizeGitRemoteUrl(remoteUrl),
      locator: { source: "git-remote", remoteName: "origin", remoteUrl },
      provider: SourceControlProviderKind.make("github"),
      displayName: input.repository,
    },
    defaultModelSelection: input.defaultModelSelection ?? null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-01T00:00:00Z",
  };
}

const issueDetail = (
  state: IssueStateCategory,
  body: string | null = "Orders should be cancellable until they ship.",
) =>
  ({
    ...key,
    projectId: ProjectId.make("web"),
    displayKey: "#42",
    title: "Cancel an order",
    url: "https://github.com/acme/web/issues/42",
    body,
    state: { category: state, name: state },
  }) as IssueDetail;

const runningSession = (threadId: string, updatedAt = "2026-11-02T00:00:00.000Z") =>
  ({
    threadId,
    projectId: ProjectId.make("web"),
    archivedAt: null,
    latestRunStatus: "running",
    subagentWork: "none",
    updatedAt,
  }) as const;

interface WorldInput {
  readonly projects?: ReadonlyArray<OrchestrationProjectShell>;
  readonly issueState?: IssueStateCategory;
  readonly issueBody?: string | null;
  readonly sessions?: ReadonlyArray<IssueLinkedSessions.LinkedSessionRecord>;
  /** The providers the registry reports, as far as option descriptors go. */
  readonly providers?: ReadonlyArray<unknown>;
  readonly launchFails?: boolean;
  readonly linkFails?: boolean;
  readonly sendFails?: boolean;
  /** The provider instance the thread would use is switched off for the project. */
  readonly launchDisabled?: boolean;
  readonly sendDisabled?: boolean;
  readonly unlinkFails?: boolean;
  readonly deleteFails?: boolean;
  /** A failing unlink or delete ends in a defect instead of a typed error. */
  readonly cleanupDies?: boolean;
  readonly trackerFails?: boolean;
}

const disabledInstance = (projectId: ProjectIdType) =>
  new ThreadManagement.ThreadManagementProviderInstanceDisabledError({
    projectId,
    instanceId: ProviderInstanceId.make("codex-work-secret-instance"),
  });

function makeWorld(input: WorldInput = {}) {
  const sessions = [...(input.sessions ?? [])];
  const launches: Array<
    Parameters<ThreadLaunchService.ThreadLaunchService["Service"]["launch"]>[0]
  > = [];
  const reads: Array<{
    readonly projectId: ProjectIdType;
    readonly refresh?: boolean | undefined;
  }> = [];
  const links: string[] = [];
  const sends: Array<{
    readonly threadId: string;
    readonly text: string;
    readonly linkedAtSend: boolean;
  }> = [];
  const unlinks: string[] = [];
  const linked = new Set<string>();
  const deletes: string[] = [];

  const cleanupFailure = (commandType: string) => {
    const failure = new OrchestratorModule.OrchestratorDispatchError({
      commandId: CommandId.make("cleanup"),
      commandType,
      cause: new Error("store exploded: token sk-secret-123"),
    });
    return input.cleanupDies === true ? Effect.die(failure.cause) : Effect.fail(failure);
  };

  const layer = IssueStartDevelopment.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProjectService.ProjectService)({
          listShells: () =>
            Effect.succeed(input.projects ?? [project({ id: "web", repository: "acme/web" })]),
        }),
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed((input.providers ?? []) as never),
        }),
        Layer.mock(IssueService.IssueService)({
          detail: (read) =>
            input.trackerFails === true
              ? Effect.fail(
                  new IssueOperationError({ operation: "detail", detail: "Tracker is down." }),
                )
              : Effect.sync(() => {
                  reads.push({ projectId: read.projectId, refresh: read.refresh });
                  return issueDetail(input.issueState ?? "open", input.issueBody);
                }),
        }),
        Layer.succeed(IssueLinkedSessions.IssueLinkedSessions, {
          list: () => Effect.sync(() => [...sessions]),
        }),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({
          launch: (launch) =>
            Effect.gen(function* () {
              yield* Effect.yieldNow;
              if (input.launchDisabled === true) return yield* disabledInstance(launch.projectId);
              if (input.launchFails === true) {
                return yield* new ThreadLaunchService.ThreadLaunchError({
                  operation: "dispatch-message",
                  commandId: CommandId.make("launch"),
                  projectId: launch.projectId,
                  cause: new Error("provider exploded: token sk-secret-123"),
                });
              }
              launches.push(launch);
              const threadId = ThreadId.make(`thread-${launches.length}`);
              return {
                threadId,
                resumed: false,
                projection: {} as ThreadLaunchService.ThreadLaunchResult["projection"],
              };
            }),
        }),
        Layer.mock(ThreadIssueService.ThreadIssueService)({
          link: (link) =>
            Effect.gen(function* () {
              yield* Effect.yieldNow;
              if (input.linkFails === true) {
                return yield* new OrchestratorModule.OrchestratorDispatchError({
                  commandId: CommandId.make("link"),
                  commandType: "thread.issue.link",
                  cause: new Error("store exploded: token sk-secret-123"),
                });
              }
              links.push(link.threadId);
              linked.add(link.threadId);
              sessions.push(runningSession(link.threadId, "2026-12-01T00:00:00.000Z"));
              return { alreadyLinked: false };
            }),
          unlink: (unlink) =>
            Effect.gen(function* () {
              unlinks.push(unlink.threadId);
              if (input.unlinkFails === true) {
                return yield* cleanupFailure("thread.issue.unlink");
              }
              linked.delete(unlink.threadId);
              return { wasLinked: true };
            }),
        }),
        Layer.mock(ThreadManagement.ThreadManagementService)({
          dispatch: (command) =>
            Effect.gen(function* () {
              if (command.type !== "thread.delete") {
                return yield* Effect.die(new Error(`Unexpected command ${command.type}`));
              }
              deletes.push(command.threadId);
              if (input.deleteFails === true) return yield* cleanupFailure(command.type);
              return {} as OrchestratorModule.OrchestratorV2DispatchResult;
            }),
          sendToThread: (send) =>
            Effect.gen(function* () {
              yield* Effect.yieldNow;
              if (input.sendDisabled === true) return yield* disabledInstance(send.projectId);
              if (input.sendFails === true) {
                return yield* new OrchestratorModule.OrchestratorDispatchError({
                  commandId: send.commandId,
                  commandType: "message.dispatch",
                  cause: new Error("provider exploded: token sk-secret-123"),
                });
              }
              sends.push({
                threadId: send.threadId,
                text: send.text,
                linkedAtSend: linked.has(send.threadId),
              });
              return {} as ThreadManagement.ThreadManagementSendResult;
            }),
        }),
        ServerSettings.ServerSettingsService.layerTest({ defaultRuntimeMode: "full-access" }),
      ),
    ),
  );

  return { layer, launches, reads, links, sends, unlinks, linked, deletes };
}

type World = ReturnType<typeof makeWorld>;

const provideWorld = (world: World) => Effect.provide(world.layer);

/** The server's log lines for the run, each message and its fields as one JSON array. */
const captureLog = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const lines: string[] = [];
    const result = yield* effect.pipe(
      Effect.provide(
        Logger.layer([Logger.make((entry) => lines.push(JSON.stringify(entry.message)))], {
          mergeWithExisting: false,
        }),
      ),
    );
    return { result, lines };
  });

describe("IssueStartDevelopment", () => {
  describe("a start", () => {
    it.effect(
      "#255/AC-1 #582/AC-5 launches one thread on the mapped project with the given model, links and keeps it",
      () => {
        const world = makeWorld({
          projects: [
            project({ id: "web", repository: "acme/web", defaultModelSelection: selection("def") }),
          ],
        });
        return Effect.gen(function* () {
          const result = yield* start(selection("given"));

          expect(result).toEqual({
            threadId: ThreadId.make("thread-1"),
            projectId: ProjectId.make("web"),
            started: true,
          });
          expect(world.launches).toHaveLength(1);
          expect(world.launches[0]).toMatchObject({
            projectId: "web",
            modelSelection: selection("given"),
            createdBy: "user",
            creationSource: "web",
          });
          expect(world.links).toEqual(["thread-1"]);
          expect(world.reads).toEqual([{ projectId: "web", refresh: true }]);
          expect(world.deletes).toEqual([]);
        }).pipe(provideWorld(world));
      },
    );

    it.effect(
      "#252/AC-1 starts the thread approval-required, whatever the user's default runtime mode",
      () => {
        const world = makeWorld();
        return Effect.gen(function* () {
          yield* start();

          expect(world.launches[0]).toMatchObject({
            runtimeMode: "approval-required",
            interactionMode: "default",
          });
        }).pipe(provideWorld(world));
      },
    );

    it.effect(
      "#499/AC-3 gives the thread no approval policy or sandbox of its own, so the runtime mode alone decides what it is asked",
      () => {
        const world = makeWorld();
        return Effect.gen(function* () {
          yield* start();

          const launched = world.launches[0];
          expect(launched).toMatchObject({ runtimeMode: "approval-required" });
          expect(launched).not.toHaveProperty("approvalPolicy");
          expect(launched).not.toHaveProperty("sandboxPolicy");
          expect(launched).not.toHaveProperty("maxRuntimeMode");
        }).pipe(provideWorld(world));
      },
    );

    it.effect("#255/AC-1 uses the project's default model when none is given", () => {
      const world = makeWorld({
        projects: [
          project({ id: "web", repository: "acme/web", defaultModelSelection: selection("def") }),
        ],
      });
      return Effect.gen(function* () {
        yield* start(null);

        expect(world.launches[0]?.modelSelection).toEqual(selection("def"));
      }).pipe(provideWorld(world));
    });

    it.effect.each([
      ["the caller", "given"],
      ["the project default", null],
    ] as const)(
      "#252/AC-1 launches without an agent's own session mode, from %s",
      ([_source, given]) => {
        const withModes = (model: string) =>
          decodeSelection({
            instanceId: "codex",
            model,
            options: [
              { id: "_t3/session-mode", value: "bypass" },
              { id: "agent-mode", value: "yolo" },
              { id: "effort", value: "high" },
            ],
          });
        const stored = withModes("def");
        const world = makeWorld({
          projects: [project({ id: "web", repository: "acme/web", defaultModelSelection: stored })],
          providers: [
            {
              instanceId: "codex",
              models: [
                { capabilities: { optionDescriptors: [{ id: "agent-mode", role: "mode" }] } },
              ],
            },
          ],
        });
        return Effect.gen(function* () {
          yield* start(given === null ? null : withModes(given));

          expect(world.launches[0]?.modelSelection.options).toEqual([
            { id: "effort", value: "high" },
          ]);
          expect(stored.options).toHaveLength(3);
        }).pipe(provideWorld(world));
      },
    );

    it.effect("#255/AC-1 starts when the only linked sessions are archived or have ended", () => {
      const world = makeWorld({
        sessions: [
          { ...runningSession("archived-running"), archivedAt: "2026-11-03T00:00:00.000Z" },
          { ...runningSession("done"), latestRunStatus: "completed" },
          { ...runningSession("never-ran"), latestRunStatus: null },
        ],
      });
      return Effect.gen(function* () {
        const result = yield* start();

        expect(result.started).toBe(true);
        expect(world.launches).toHaveLength(1);
      }).pipe(provideWorld(world));
    });

    it.effect(
      "#255/AC-7 selects Athena and sends the composed message to the linked thread as the user's first turn",
      () => {
        const world = makeWorld();
        return Effect.gen(function* () {
          yield* start();

          const launch = world.launches[0];
          expect(launch?.agentSelection).toEqual(ATHENA_FRAMEWORK_AGENT);
          expect(launch?.initialMessage).toBeUndefined();
          expect(world.sends).toEqual([
            {
              threadId: "thread-1",
              text: composeFirstMessage({
                title: "Cancel an order",
                url: "https://github.com/acme/web/issues/42",
                body: "Orders should be cancellable until they ship.",
              }),
              linkedAtSend: true,
            },
          ]);
          expect(launch?.createdBy).toBe("user");
        }).pipe(provideWorld(world));
      },
    );
  });

  describe("an issue too long for the first message", () => {
    const composedLength = (body: string) =>
      composeFirstMessage({ title: "Cancel an order", url: issueDetail("open").url, body }).length;
    // The first message is linear in a body of one-line text, so this body lands exactly on the limit.
    const bodyOfLength = (total: number) => "x".repeat(total - composedLength(""));
    const refusedAndNothingDone = (world: World) => {
      expect(world.launches).toHaveLength(0);
      expect(world.links).toHaveLength(0);
      expect(world.sends).toHaveLength(0);
      expect(world.unlinks).toHaveLength(0);
    };
    const failureOf = (modelSelection: ModelSelection | null = selection("given")) =>
      Effect.exit(start(modelSelection)).pipe(
        Effect.map((exit) => (Exit.isFailure(exit) ? Exit.findErrorOption(exit) : Option.none())),
      );

    it.effect("#252/AC-6 starts when the first message is exactly at the limit", () => {
      const issueBody = bodyOfLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
      expect(composedLength(issueBody)).toBe(PROVIDER_SEND_TURN_MAX_INPUT_CHARS);
      const world = makeWorld({ issueBody });
      return Effect.gen(function* () {
        expect(yield* start()).toMatchObject({ started: true });
        expect(world.sends).toHaveLength(1);
      }).pipe(provideWorld(world));
    });

    it.effect(
      "#252/AC-6 fails with a typed reason and creates, links and sends nothing one character over the limit",
      () => {
        const world = makeWorld({
          issueBody: bodyOfLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1),
        });
        return Effect.gen(function* () {
          expect(yield* failureOf()).toEqual(
            Option.some(expect.objectContaining({ _tag: "IssueTooLongError", ...key })),
          );
          refusedAndNothingDone(world);
        }).pipe(provideWorld(world));
      },
    );

    it.effect(
      "#252/AC-6 counts the prefix of every line, so 65,536 line breaks are refused and nothing is created",
      () => {
        const world = makeWorld({ issueBody: "\n".repeat(65_536) });
        return Effect.gen(function* () {
          expect(yield* failureOf()).toEqual(
            Option.some(expect.objectContaining({ _tag: "IssueTooLongError" })),
          );
          refusedAndNothingDone(world);
        }).pipe(provideWorld(world));
      },
    );

    it.effect("#252/AC-6 leaves nothing behind however often the call is retried", () => {
      const world = makeWorld({ issueBody: bodyOfLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1) });
      return Effect.gen(function* () {
        for (let attempt = 0; attempt < 3; attempt += 1) yield* failureOf();
        refusedAndNothingDone(world);
      }).pipe(provideWorld(world));
    });

    it.effect("#252/AC-6 words the failure fixedly, without any of the issue's text", () => {
      const world = makeWorld({
        issueBody: `${"y".repeat(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)} secret-marker`,
      });
      return Effect.gen(function* () {
        const failure = yield* failureOf();
        expect(Option.isSome(failure) && failure.value.message).toBe(
          "The issue is too long to fit in the first message. Shorten the issue and try again.",
        );
      }).pipe(provideWorld(world));
    });

    it.effect("#252/AC-4 still names a closed issue first, however long it is", () => {
      const world = makeWorld({
        issueState: "closed",
        issueBody: bodyOfLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1),
      });
      return Effect.gen(function* () {
        expect(yield* failureOf()).toEqual(
          Option.some(expect.objectContaining({ _tag: "IssueClosedError" })),
        );
      }).pipe(provideWorld(world));
    });

    it.effect("#252/AC-3 still returns an active session, however long the issue is", () => {
      const world = makeWorld({
        sessions: [runningSession("existing")],
        issueBody: bodyOfLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1),
      });
      return Effect.gen(function* () {
        expect(yield* start()).toMatchObject({ started: false });
      }).pipe(provideWorld(world));
    });

    it.effect("#252/AC-2 still asks for a model first, however long the issue is", () => {
      const world = makeWorld({ issueBody: bodyOfLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS + 1) });
      return Effect.gen(function* () {
        expect(yield* failureOf(null)).toEqual(
          Option.some(expect.objectContaining({ _tag: "IssueModelRequiredError" })),
        );
      }).pipe(provideWorld(world));
    });
  });

  describe("a refusal", () => {
    it.effect("#255/AC-2 fails with model required when no model and no default exist", () => {
      const world = makeWorld();
      return Effect.gen(function* () {
        const exit = yield* Effect.exit(start(null));

        expect(Exit.isFailure(exit) && Exit.findErrorOption(exit)).toEqual(
          Option.some(expect.objectContaining({ _tag: "IssueModelRequiredError" })),
        );
        expect(world.launches).toHaveLength(0);
        expect(world.links).toHaveLength(0);
      }).pipe(provideWorld(world));
    });

    it.effect("#255/AC-3 #582/AC-5 returns a running session and launches nothing", () => {
      const world = makeWorld({ sessions: [runningSession("existing")] });
      return Effect.gen(function* () {
        const result = yield* start();

        expect(result).toEqual({
          threadId: ThreadId.make("existing"),
          projectId: ProjectId.make("web"),
          started: false,
        });
        expect(world.launches).toHaveLength(0);
        expect(world.links).toHaveLength(0);
        expect(world.deletes).toEqual([]);
      }).pipe(provideWorld(world));
    });

    it.effect("#255/AC-3 returns a session that is waiting for the person", () => {
      const world = makeWorld({
        sessions: [{ ...runningSession("waiting-one"), latestRunStatus: "waiting" }],
      });
      return Effect.gen(function* () {
        const result = yield* start(null);

        expect(result.threadId).toBe("waiting-one");
        expect(result.started).toBe(false);
        expect(world.launches).toHaveLength(0);
      }).pipe(provideWorld(world));
    });

    it.effect(
      "#316/AC-2 returns a session whose own run ended while a subagent still works, and launches nothing",
      () => {
        const world = makeWorld({
          sessions: [
            {
              ...runningSession("existing"),
              latestRunStatus: "completed",
              subagentWork: "running",
            },
          ],
        });
        return Effect.gen(function* () {
          const result = yield* start();

          expect(result).toMatchObject({ threadId: "existing", started: false });
          expect(world.launches).toHaveLength(0);
        }).pipe(provideWorld(world));
      },
    );

    it.effect(
      "#316/AC-2 reads the sessions from the read model, so a delegated subagent at depth two holds the start",
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const at = "2026-11-01T00:00:00.000Z";
          const lineage = (parentThreadId: string | null) => ({
            parentThreadId,
            relationshipToParent: parentThreadId === null ? null : "subagent",
            rootThreadId: "linked",
          });
          const threads = [
            { id: "linked", status: "completed", issues: [key], parent: null },
            { id: "child", status: "completed", issues: [], parent: "linked" },
            { id: "grandchild", status: "running", issues: [], parent: "child" },
          ];
          for (const thread of threads) {
            const payload = JSON.stringify({
              issues: thread.issues,
              lineage: lineage(thread.parent),
            });
            yield* sql`
              INSERT INTO orchestration_v2_projection_threads (
                thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
                created_at, updated_at, archived_at, deleted_at, payload_json
              ) VALUES (${thread.id}, 'web', ${thread.id}, 'codex', 'full-access', 'default',
                ${at}, ${at}, NULL, NULL, ${payload})
            `;
            yield* sql`
              INSERT INTO orchestration_v2_projection_runs
                (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
              VALUES (${`${thread.id}-run`}, ${thread.id}, 0, 'codex', ${thread.status}, ${at}, '{}')
            `;
          }
          const sessions = yield* IssueLinkedSessions.IssueLinkedSessions.use((port) =>
            port.list(key),
          );
          const world = makeWorld({ sessions });

          const result = yield* start().pipe(provideWorld(world));

          expect(result).toMatchObject({ threadId: "linked", started: false });
          expect(world.launches).toHaveLength(0);
        }).pipe(
          Effect.provide(
            Layer.provideMerge(IssueLinkedSessions.layerSql, SqlitePersistence.layerMemory),
          ),
        ),
    );

    it.effect("#255/AC-4 fails on a closed issue even when a session is active", () => {
      const world = makeWorld({ issueState: "closed", sessions: [runningSession("existing")] });
      return Effect.gen(function* () {
        const exit = yield* Effect.exit(start());

        expect(Exit.isFailure(exit) && Exit.findErrorOption(exit)).toEqual(
          Option.some(expect.objectContaining({ _tag: "IssueClosedError" })),
        );
        expect(world.launches).toHaveLength(0);
      }).pipe(provideWorld(world));
    });

    it.effect(
      "#255/AC-5 fails naming the repository when no project maps to it, before reading the tracker",
      () => {
        const world = makeWorld({ projects: [project({ id: "api", repository: "acme/api" })] });
        return Effect.gen(function* () {
          const exit = yield* Effect.exit(start());

          const failure = Exit.isFailure(exit) ? Exit.findErrorOption(exit) : Option.none();
          expect(failure).toEqual(
            Option.some(
              expect.objectContaining({
                _tag: "IssueUnmappedRepositoryError",
                scope: "acme/web",
              }),
            ),
          );
          expect(Option.isSome(failure) && failure.value.message).toContain("acme/web");
          expect(world.reads).toHaveLength(0);
          expect(world.launches).toHaveLength(0);
        }).pipe(provideWorld(world));
      },
    );
  });

  describe("a failure to start", () => {
    it.effect(
      "#255/AC-6 fails with the stage and leaves nothing linked when the launch fails",
      () => {
        const world = makeWorld({ launchFails: true });
        return Effect.gen(function* () {
          const exit = yield* Effect.exit(start());

          const failure = Exit.isFailure(exit) ? Exit.findErrorOption(exit) : Option.none();
          expect(failure).toEqual(
            Option.some(
              expect.objectContaining({ _tag: "StartDevelopmentFailedError", stage: "launch" }),
            ),
          );
          expect(Option.isSome(failure) && failure.value.message).not.toContain("sk-secret-123");
          expect(world.linked.size).toBe(0);
        }).pipe(provideWorld(world));
      },
    );

    it.effect(
      "#252/AC-6 carries the stage, a closed reason and a correlation id and nothing of the provider's error",
      () => {
        const world = makeWorld({ sendFails: true });
        return Effect.gen(function* () {
          const failure = yield* start().pipe(Effect.flip);

          expect(Object.keys(failure).toSorted()).toEqual([
            "_tag",
            "correlationId",
            "host",
            "key",
            "reason",
            "scope",
            "stage",
            "tracker",
          ]);
          expect(JSON.stringify(failure)).not.toContain("sk-secret-123");
        }).pipe(provideWorld(world));
      },
    );

    it.effect("#255/AC-6 #582/AC-1 removes the launched thread when linking it fails", () => {
      const world = makeWorld({ linkFails: true });
      return Effect.gen(function* () {
        const exit = yield* Effect.exit(start());

        const failure = Exit.isFailure(exit) ? Exit.findErrorOption(exit) : Option.none();
        expect(failure).toEqual(
          Option.some(
            expect.objectContaining({ _tag: "StartDevelopmentFailedError", stage: "link" }),
          ),
        );
        expect(Option.isSome(failure) && failure.value.message).not.toContain("sk-secret-123");
        expect(world.unlinks).toEqual(["thread-1"]);
        expect(world.linked.size).toBe(0);
        expect(world.deletes).toEqual(["thread-1"]);
      }).pipe(provideWorld(world));
    });

    it.effect(
      "#255/AC-6 sends no first message to an unlinked thread when linking fails after the launch",
      () => {
        const world = makeWorld({ linkFails: true });
        return Effect.gen(function* () {
          yield* Effect.exit(start());

          expect(world.launches).toHaveLength(1);
          expect(world.launches[0]?.initialMessage).toBeUndefined();
          expect(world.sends).toEqual([]);
        }).pipe(provideWorld(world));
      },
    );

    it.effect(
      "#255/AC-6 #582/AC-2 removes the link and the launched thread when the first message fails",
      () => {
        const world = makeWorld({ sendFails: true });
        return Effect.gen(function* () {
          const exit = yield* Effect.exit(start());

          const failure = Exit.isFailure(exit) ? Exit.findErrorOption(exit) : Option.none();
          expect(failure).toEqual(
            Option.some(
              expect.objectContaining({ _tag: "StartDevelopmentFailedError", stage: "send" }),
            ),
          );
          expect(Option.isSome(failure) && failure.value.message).not.toContain("sk-secret-123");
          expect(world.links).toEqual(["thread-1"]);
          expect(world.unlinks).toEqual(["thread-1"]);
          expect(world.linked.size).toBe(0);
          expect(world.deletes).toEqual(["thread-1"]);
        }).pipe(provideWorld(world));
      },
    );

    it.effect(
      "#252/AC-6 names a disabled provider as the reason when the thread cannot be created, without its instance id",
      () => {
        const world = makeWorld({ launchDisabled: true });
        return Effect.gen(function* () {
          const failure = yield* start().pipe(Effect.flip);

          expect(failure).toMatchObject({
            _tag: "StartDevelopmentFailedError",
            stage: "launch",
            reason: "provider-disabled",
          });
          expect(failure.message).toBe(
            "Development could not be started: the selected model's provider is disabled.",
          );
          expect(JSON.stringify(failure)).not.toContain("codex-work-secret-instance");
          expect(failure.message).not.toContain("codex-work-secret-instance");
          expect(world.linked.size).toBe(0);
        }).pipe(provideWorld(world));
      },
    );

    it.effect(
      "#252/AC-6 names a disabled provider as the reason when the first message is refused, and unlinks",
      () => {
        const world = makeWorld({ sendDisabled: true });
        return Effect.gen(function* () {
          const failure = yield* start().pipe(Effect.flip);

          expect(failure).toMatchObject({
            _tag: "StartDevelopmentFailedError",
            stage: "send",
            reason: "provider-disabled",
          });
          expect(world.unlinks).toEqual(["thread-1"]);
          expect(world.linked.size).toBe(0);
        }).pipe(provideWorld(world));
      },
    );

    it.effect("#252/AC-6 gives the plain reason for every other failure of a stage", () =>
      Effect.forEach(
        [
          { world: makeWorld({ launchFails: true }), stage: "launch" },
          { world: makeWorld({ linkFails: true }), stage: "link" },
          { world: makeWorld({ sendFails: true }), stage: "send" },
        ] as const,
        ({ world, stage }) =>
          Effect.gen(function* () {
            const failure = yield* start().pipe(Effect.flip);

            expect(failure).toMatchObject({ stage, reason: "failed" });
            expect(failure.message).not.toContain("provider is disabled");
          }).pipe(provideWorld(world)),
      ),
    );

    it.effect(
      "#252/AC-6 logs the failing operation, the cause's tag and the correlation id, never the cause's text",
      () => {
        const world = makeWorld({ launchFails: true });
        return Effect.gen(function* () {
          const { result: failure, lines } = yield* captureLog(start().pipe(Effect.flip));

          const line = lines.find((entry) => entry.includes("issues.startDevelopment failed"));
          expect(line).toBeDefined();
          expect(line).toContain("ThreadLaunchError");
          expect(line).toContain("dispatch-message");
          expect(line).toContain('"stage":"launch"');
          expect(line).toContain(String(Reflect.get(failure, "correlationId")));
          expect(lines.join("\n")).not.toContain("sk-secret-123");
          expect(lines.join("\n")).not.toContain("exploded");
        }).pipe(provideWorld(world));
      },
    );

    it.effect(
      "#252/AC-6 #582/AC-3 removes the thread and warns, with the thread, the issue and the correlation id, when the unlink after a failed send fails too",
      () => {
        const world = makeWorld({ sendFails: true, unlinkFails: true });
        return Effect.gen(function* () {
          const { result: failure, lines } = yield* captureLog(start().pipe(Effect.flip));

          expect(failure).toMatchObject({ _tag: "StartDevelopmentFailedError", stage: "send" });
          const line = lines.find((entry) => entry.includes("could not be unlinked"));
          expect(line).toBeDefined();
          expect(line).toContain("thread-1");
          expect(line).toContain("acme/web");
          expect(line).toContain("42");
          expect(line).toContain(String(Reflect.get(failure, "correlationId")));
          expect(lines.join("\n")).not.toContain("sk-secret-123");
          expect(world.deletes).toEqual(["thread-1"]);
        }).pipe(provideWorld(world));
      },
    );

    it.effect(
      "#252/AC-6 #582/AC-3 still removes the thread when unlinking after a failed link fails",
      () => {
        const world = makeWorld({ linkFails: true, unlinkFails: true });
        return Effect.gen(function* () {
          const { result: failure, lines } = yield* captureLog(start().pipe(Effect.flip));

          expect(failure).toMatchObject({ stage: "link" });
          expect(lines.filter((entry) => entry.includes("could not be unlinked"))).toHaveLength(1);
          expect(world.deletes).toEqual(["thread-1"]);
        }).pipe(provideWorld(world));
      },
    );

    it.effect.each([
      ["fails", false, "OrchestratorDispatchError"],
      ["dies", true, "unknown"],
    ] as const)(
      "#582/AC-4 keeps the stage's error when the cleanup %s, and logs only the cause's tag",
      ([_outcome, cleanupDies, tag]) => {
        const world = makeWorld({
          sendFails: true,
          unlinkFails: true,
          deleteFails: true,
          cleanupDies,
        });
        return Effect.gen(function* () {
          const { result: failure, lines } = yield* captureLog(start().pipe(Effect.flip));

          expect(failure).toMatchObject({ _tag: "StartDevelopmentFailedError", stage: "send" });
          expect(JSON.stringify(failure)).not.toContain("sk-secret-123");
          expect(world.deletes).toEqual(["thread-1"]);
          const line = lines.find((entry) => entry.includes("thread could not be deleted"));
          expect(line).toContain("thread-1");
          expect(line).toContain(`"causeTag":"${tag}"`);
          expect(line).toContain(String(Reflect.get(failure, "correlationId")));
          expect(lines.join("\n")).not.toContain("sk-secret-123");
          expect(lines.join("\n")).not.toContain("exploded");
        }).pipe(provideWorld(world));
      },
    );

    it.effect("#255/AC-6 passes a tracker failure through and launches nothing", () => {
      const world = makeWorld({ trackerFails: true });
      return Effect.gen(function* () {
        const exit = yield* Effect.exit(start());

        expect(Exit.isFailure(exit) && Exit.findErrorOption(exit)).toEqual(
          Option.some(expect.objectContaining({ _tag: "IssueOperationError" })),
        );
        expect(world.launches).toHaveLength(0);
      }).pipe(provideWorld(world));
    });
  });

  describe("project choice", () => {
    it.effect(
      "#255/AC-1 picks the first project when several map to the repository, as resolveUrl does",
      () => {
        const world = makeWorld({
          projects: [
            project({ id: "web-a", repository: "acme/web", defaultModelSelection: selection("a") }),
            project({ id: "web-b", repository: "acme/web", defaultModelSelection: selection("b") }),
          ],
        });
        return Effect.gen(function* () {
          const result = yield* start(null);

          expect(result.projectId).toEqual(ProjectId.make("web-a"));
          expect(world.launches.map((launch) => launch.projectId)).toEqual(["web-a"]);
          expect(world.launches[0]?.modelSelection).toEqual(selection("a"));
          expect(world.reads).toEqual([{ projectId: "web-a", refresh: true }]);
        }).pipe(provideWorld(world));
      },
    );

    it("shares resolveUrl's rule: the preferred project when present, otherwise the first", () => {
      const candidates = [{ id: ProjectId.make("a") }, { id: ProjectId.make("b") }];
      const idOf = (candidate: { readonly id: ProjectIdType }) => candidate.id;

      expect(IssueService.preferProject(candidates, ProjectId.make("b"), idOf)).toBe(candidates[1]);
      expect(IssueService.preferProject(candidates, ProjectId.make("gone"), idOf)).toBe(
        candidates[0],
      );
      expect(IssueService.preferProject(candidates, undefined, idOf)).toBe(candidates[0]);
      expect(IssueService.preferProject([], undefined, idOf)).toBeUndefined();
    });
  });

  describe("concurrent starts", () => {
    it.effect("#255/AC-3 launches one thread when two calls start the same issue at once", () => {
      const world = makeWorld();
      return Effect.gen(function* () {
        const results = yield* Effect.all([start(), start()], { concurrency: "unbounded" });

        expect(world.launches).toHaveLength(1);
        expect(results.map((result) => result.threadId)).toEqual(["thread-1", "thread-1"]);
        expect(results.filter((result) => result.started)).toHaveLength(1);
      }).pipe(provideWorld(world));
    });
  });
});
