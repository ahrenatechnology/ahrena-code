import {
  PROVIDER_THREAD_IN_USE_FAILURE_CODE,
  type ChatAttachment,
  type MessageId,
  type ModelSelection,
  type OrchestrationMessageContext,
  type OrchestrationV2ProviderThreadHolder,
  type ProviderInteractionMode,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import { unsentManualContinuationSource } from "@t3tools/shared/orchestrationV2ManualContinuation";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { msg, type M } from "gt-i18n";

import type { StartThreadTurnInput } from "../operations/index.ts";
import type { ThreadStructure, ThreadStructureRuntime } from "./models.ts";

export interface ThreadInUseRetry {
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly context?: OrchestrationMessageContext;
  readonly modelSelection: ModelSelection;
}

export interface ThreadInUse {
  readonly holder: OrchestrationV2ProviderThreadHolder | null;
  readonly retry: ThreadInUseRetry | null;
}

/** Whether the thread's last failure says another process is writing to its conversation. */
export function isThreadInUse(
  runtime: Pick<ThreadStructureRuntime, "lastErrorCode"> | null | undefined,
): boolean {
  return runtime?.lastErrorCode === PROVIDER_THREAD_IN_USE_FAILURE_CODE;
}

export function deriveThreadInUse(
  projection: Pick<
    ThreadStructure,
    "runs" | "turnItems" | "attempts" | "providerTurns" | "messages"
  >,
  runtime: Pick<ThreadStructureRuntime, "lastErrorCode"> | null | undefined,
  canOperate: boolean,
): ThreadInUse | null {
  if (!isThreadInUse(runtime)) return null;
  const run = latestExecutedRun(projection.runs);
  if (run === null) return null;
  const holder = latestRootProviderFailure(run, projection.turnItems)?.threadHolder ?? null;
  // A resumed run's own message is empty; the one the provider never received is on its source.
  const source = unsentManualContinuationSource(
    { manualContinuationOfRunId: run.manualContinuationOfRunId },
    projection,
  );
  const message = projection.messages.find(
    (candidate) => candidate.id === (source ?? run).userMessageId,
  );
  if (
    !canOperate ||
    message === undefined ||
    // A client turn cannot carry these, so resending a wake could deliver it twice.
    message.delegatedCompletion !== undefined ||
    message.notification !== undefined ||
    (message.text.trim().length === 0 && message.attachments.length === 0)
  ) {
    return { holder, retry: null };
  }
  return {
    holder,
    retry: {
      text: message.text,
      attachments: message.attachments,
      ...(message.context === undefined ? {} : { context: message.context }),
      modelSelection: run.modelSelection,
    },
  };
}

/** The new turn that sends the failed one's message again. */
export function threadInUseRetryTurn(
  thread: {
    readonly id: ThreadId;
    readonly runtimeMode: RuntimeMode;
    readonly interactionMode: ProviderInteractionMode;
  },
  retry: ThreadInUseRetry,
  messageId: MessageId,
): StartThreadTurnInput {
  return {
    threadId: thread.id,
    message: {
      messageId,
      role: "user",
      text: retry.text,
      attachments: retry.attachments,
      ...(retry.context === undefined ? {} : { context: retry.context }),
    },
    modelSelection: retry.modelSelection,
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    dispatchMode: "start",
  };
}

function sentenceFor(
  clientKind: OrchestrationV2ProviderThreadHolder["clientKind"],
  time: string | null,
) {
  switch (clientKind) {
    case "ahrena_code":
      return time === null
        ? msg("An earlier Ahrena Code session is still holding this conversation.")
        : msg`An earlier Ahrena Code session still holds this conversation, since about ${{ time }}.`;
    case "chatgpt_app":
      return time === null
        ? msg("An external client, the ChatGPT desktop app, is holding this conversation.")
        : msg`An external client, the ChatGPT desktop app, has held this conversation since about ${{ time }}.`;
    case "codex_app":
      return time === null
        ? msg("An external client, the Codex app, is holding this conversation.")
        : msg`An external client, the Codex app, has held this conversation since about ${{ time }}.`;
    case "codex_cli":
      return time === null
        ? msg("An external client, the Codex CLI, is holding this conversation.")
        : msg`An external client, the Codex CLI, has held this conversation since about ${{ time }}.`;
    case "ide":
      return time === null
        ? msg("An external client, an editor extension, is holding this conversation.")
        : msg`An external client, an editor extension, has held this conversation since about ${{ time }}.`;
    case "unknown":
      return time === null
        ? msg("Another Codex process is holding this conversation.")
        : msg`Another Codex process has held this conversation since about ${{ time }}.`;
  }
}

const TITLES = {
  ahrena_code: msg("Ahrena Code still has this conversation open"),
  chatgpt_app: msg("Quit the ChatGPT app"),
  codex_app: msg("Quit the Codex app"),
  codex_cli: msg("Close the Codex CLI"),
  ide: msg("Close the editor extension"),
  unknown: msg("Close the other Codex client"),
};

function processLine(holder: OrchestrationV2ProviderThreadHolder) {
  const { processName: name, pid } = holder;
  if (name !== null) {
    return pid === null ? msg`Process ${{ name }}.` : msg`Process ${{ name }} (pid ${{ pid }}).`;
  }
  return pid === null ? null : msg`Process pid ${{ pid }}.`;
}

/** The card's copy. `since` is already formatted, and only an estimate. */
export function describeThreadInUse(
  holder: OrchestrationV2ProviderThreadHolder | null,
  since: string | null,
  resolve: M,
  canResume: boolean,
): {
  readonly title: string;
  readonly details: ReadonlyArray<string>;
  readonly actionLabel: string;
} {
  const clientKind = holder?.clientKind ?? "unknown";
  const details = [resolve(sentenceFor(clientKind, since))];
  if (clientKind === "chatgpt_app" || clientKind === "codex_app") {
    details.push(
      resolve(msg("Ending only its engine does not help, because the app starts it again.")),
    );
  } else if (clientKind === "ahrena_code") {
    details.push(
      resolve(
        canResume
          ? msg("Use Resume here to continue in this session once that session has finished.")
          : msg("You can continue here once that session has finished."),
      ),
    );
  } else if (holder !== null) {
    const line = processLine(holder);
    if (line !== null) details.push(resolve(line));
  }
  return {
    title: resolve(TITLES[clientKind]),
    details,
    actionLabel: resolve(clientKind === "ahrena_code" ? msg("Resume here") : msg("Try again")),
  };
}
