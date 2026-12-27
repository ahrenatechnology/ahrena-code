import {
  AHRENA_AUTO_ID,
  CommandId,
  type OrchestrationV2Run,
  type RunId,
  type ThreadId,
  TextGenerationError,
} from "@t3tools/contracts";
import { autoInteractionAllowsCompletion } from "../ahrena/autoOutcome.ts";
import {
  applyConversationMode,
  autoCoordinationPrompt,
  type ConversationTurn,
  latestQuestionTask,
  shortReplyBypassesModel,
} from "../ahrena/autoCoordination.ts";
import {
  autoDraftsIn,
  isWrittenByPerson,
  lastAutoReply,
  readAutoRequest,
} from "../ahrena/autoDraft.ts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { definitiveStartRejectionReason } from "./DefinitiveStartRejection.ts";
import { ProviderTurnStartError } from "./ProviderTurnStartService.ts";
import * as Option from "effect/Option";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { makeProjectProviderAccess } from "./ProjectProviderAccess.ts";

// Enough of the parent's latest user-role messages to see past completion wakes.
const RECENT_USER_MESSAGES = 50;
const RECENT_CONVERSATION_MESSAGES = 13;

export class AutoCoordinationService extends Context.Service<
  AutoCoordinationService,
  {
    readonly prepare: (
      threadId: ThreadId,
      runId: RunId,
    ) => Effect.Effect<void, ProviderTurnStartError>;
  }
>()("ahrena-code/orchestration-v2/AutoCoordinationService") {}

export const layer = Layer.effect(
  AutoCoordinationService,
  Effect.gen(function* () {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const installation = yield* ProviderInstallationGate.ProviderInstallationGate;
    const settings = yield* ServerSettings.ServerSettingsService;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const allows = yield* makeProjectProviderAccess;
    return AutoCoordinationService.of({
      prepare: Effect.fn("AutoCoordinationService.prepare")(function* (threadId, runId) {
        let startingRun: OrchestrationV2Run | undefined;
        return yield* Effect.gen(function* () {
          const thread = yield* projections.getThread(threadId);
          if (thread.agentSelection?.id !== AHRENA_AUTO_ID) return;
          const run = yield* projections.getRun(threadId, runId);
          if (!run || run.status !== "starting") return;
          startingRun = run;
          const records = yield* projections.getThreadRecords(threadId, ["messages", "subagents"], {
            messageIds: [run.userMessageId],
          });
          const message = records.messages.find((item) => item.id === run.userMessageId);
          if (
            !message ||
            message.delegatedCompletion !== undefined ||
            message.text.trimStart().startsWith("/")
          )
            return;
          if (run.autoSpecialistInteraction?.runtimeDecision?.requestId === run.userMessageId)
            return;
          if (run.activeAttemptId === null) return;
          const configuration = yield* settings.getSettings;
          if (!(yield* allows(configuration, records.thread.projectId, run.providerInstanceId)))
            return yield* new TextGenerationError({
              operation: "generateAutoCoordination",
              detail: "The selected provider is not allowed for this project.",
            });
          const tasks = records.subagents.filter(
            (task) => task.origin === "app_owned" && task.childThreadId !== null,
          );
          const recent = yield* projections.getThreadRecords(threadId, ["messages"], {
            messageRoles: ["user", "assistant"],
            recentMessageLimit: RECENT_CONVERSATION_MESSAGES,
          });
          // A comment on an older reply needs that reply, or its drafts have no id to name.
          const quoted = readAutoRequest(message).quotes.flatMap((quote) => {
            const id = quote.commentedMessageId;
            return id === undefined || recent.messages.some((item) => item.id === id) ? [] : [id];
          });
          const older =
            quoted.length === 0
              ? []
              : (yield* projections.getThreadRecords(threadId, ["messages"], {
                  messageIds: quoted,
                })).messages;
          const conversation: ReadonlyArray<ConversationTurn> = [...older, ...recent.messages]
            .filter((item) => item.id !== message.id && item.text.trim() !== "")
            .flatMap((item) =>
              item.role === "user" || item.role === "assistant"
                ? [
                    {
                      id: item.id,
                      role: item.role,
                      text: item.text,
                      automated: item.role === "user" && !isWrittenByPerson(item),
                    },
                  ]
                : [],
            );
          let sourceRunId = run.restartContinuationOfRunId;
          let accepted: OrchestrationV2Run["autoSpecialistInteraction"];
          const visited = new Set<RunId>();
          while (sourceRunId !== undefined) {
            if (visited.has(sourceRunId) || visited.size >= 32)
              return yield* new TextGenerationError({
                operation: "generateAutoCoordination",
                detail:
                  "Auto restart history is cyclic or exceeds the reconciliation limit. No work was resent.",
              });
            visited.add(sourceRunId);
            const previous = yield* projections.getRun(threadId, sourceRunId);
            if (!previous)
              return yield* new TextGenerationError({
                operation: "generateAutoCoordination",
                detail: "Auto restart evidence is unavailable. No work was resent.",
              });
            if (previous.autoSpecialistInteraction?.workPending) break;
            const interaction = previous.autoSpecialistInteraction;
            if (interaction && autoInteractionAllowsCompletion(interaction, false)) {
              accepted = interaction;
              break;
            }
            // Legacy delegates predate per-run receipts but retain their originating run.
            const legacy = tasks.findLast((task) => task.runId === previous.id);
            if (legacy) {
              accepted = { taskId: legacy.id, kind: "handoff" };
              break;
            }
            sourceRunId = previous.restartContinuationOfRunId;
          }
          const project = yield* projects.get(records.thread.projectId);
          if (Option.isNone(project))
            return yield* new TextGenerationError({
              operation: "generateAutoCoordination",
              detail: "The project no longer exists.",
            });
          const asked = latestQuestionTask(tasks);
          let questionTaskId: (typeof tasks)[number]["id"] | null = null;
          const draftPending = lastAutoReply(conversation).some(
            (turn) => autoDraftsIn(turn).length > 0,
          );
          if (asked !== undefined && !draftPending) {
            const recent = yield* projections.getThreadRecords(threadId, ["messages"], {
              messageRoles: ["user"],
              recentMessageLimit: RECENT_USER_MESSAGES,
            });
            const child =
              asked.childThreadId === null
                ? null
                : yield* projections.findThread(asked.childThreadId);
            if (
              shortReplyBypassesModel(message, asked, tasks, {
                userMessages: recent.messages,
                messagesTruncated: recent.messages.length >= RECENT_USER_MESSAGES,
                child,
              })
            )
              questionTaskId = asked.id;
          }
          const proposal =
            accepted && autoInteractionAllowsCompletion(accepted, false)
              ? {
                  action: "consult" as const,
                  taskId: accepted.taskId,
                  agentSelection: null,
                  handoff:
                    "Reconcile previously accepted work after restart; do not send the request twice.",
                }
              : questionTaskId !== null
                ? {
                    action: "continue" as const,
                    taskId: questionTaskId,
                    agentSelection: null,
                    topics: null,
                    handoff:
                      "The user's short reply answers the question this task ended with; continue the task with it.",
                  }
                : yield* installation.execute(
                    run.providerInstanceId,
                    Effect.gen(function* () {
                      const currentSettings = yield* settings.getSettings;
                      const instance = yield* registry.getInstance(run.providerInstanceId);
                      const generate = instance?.textGeneration.generateAutoCoordination;
                      if (
                        !instance?.enabled ||
                        !generate ||
                        !(yield* allows(
                          currentSettings,
                          records.thread.projectId,
                          run.providerInstanceId,
                        ))
                      )
                        return yield* new TextGenerationError({
                          operation: "generateAutoCoordination",
                          detail:
                            "The selected provider cannot propose an Auto decision under the current project policy.",
                          unsupported: true,
                        });
                      return yield* generate({
                        // Routing precedes workspace restoration and only needs the request/task data.
                        cwd: project.value.workspaceRoot,
                        modelSelection: run.modelSelection,
                        prompt: autoCoordinationPrompt(
                          message,
                          tasks,
                          currentSettings.autoPersona,
                          conversation,
                          asked?.id,
                        ),
                      });
                    }),
                  );
          const decision = applyConversationMode(proposal, message.text, tasks);
          const selected = tasks.find((task) => task.id === decision.taskId);
          yield* threads.dispatch({
            type: "auto.request.resolve",
            commandId: CommandId.make(`auto-route:${run.id}`),
            threadId,
            runId,
            attemptId: run.activeAttemptId,
            childThreadId:
              decision.action === "continue" ? (selected?.childThreadId ?? null) : null,
            proposal: decision,
          });
        }).pipe(
          Effect.mapError((cause) => {
            const definitiveReason = definitiveStartRejectionReason(cause);
            return new ProviderTurnStartError({
              runId,
              cause,
              ...(definitiveReason === undefined ? {} : { definitiveReason }),
              ...(startingRun?.activeAttemptId ? { attemptId: startingRun.activeAttemptId } : {}),
              ...(startingRun?.rootNodeId ? { rootNodeId: startingRun.rootNodeId } : {}),
            });
          }),
        );
      }),
    });
  }),
);
