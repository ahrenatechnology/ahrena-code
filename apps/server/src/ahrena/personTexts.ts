// Which messages of a thread a person wrote, for the web-fetch checks: an address in one of
// them may be opened. Text an agent, a schedule or the runtime put in a user message grants nothing.

import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import type { OrchestrationV2ConversationMessage, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { ProjectionStoreV2Shape } from "../orchestration-v2/ProjectionStore.ts";

// Stamped as the person's and holding other text: a model's summary of another thread, an issue's
// body, a model's question stored with its answer, and a recovery's copy of any of them (a person's
// own original stays in the thread).
export const WRITTEN_FOR_THE_PERSON =
  /^(?:handoff:|server:start-development:|async-answer:|provider-recovery:)/;

type Authorship = Pick<
  OrchestrationV2ConversationMessage,
  "role" | "createdBy" | "creationSource"
> & {
  readonly id: string;
  readonly scheduledTaskId?: unknown;
  readonly senderThreadId?: unknown;
  readonly linkedSender?: unknown;
  readonly notification?: unknown;
  readonly delegatedCompletion?: unknown;
};

export function isPersonWritten(message: Authorship): boolean {
  if (message.role !== "user" || message.createdBy !== "user") return false;
  if (
    message.scheduledTaskId !== undefined ||
    message.senderThreadId !== undefined ||
    message.linkedSender !== undefined ||
    message.notification !== undefined ||
    message.delegatedCompletion !== undefined ||
    WRITTEN_FOR_THE_PERSON.test(message.id)
  )
    return false;
  // A note on an approval is sent by the server with the person's words alone.
  return (
    message.creationSource === "web" ||
    message.creationSource === "mobile" ||
    message.id.startsWith("approval-feedback:")
  );
}

// A quote of the assistant travels inside the person's message and is not their text.
export function withoutAssistantQuotes(text: string): string {
  return collectAssistantCitations(text).reduceRight(
    (rest, { start, end }) => `${rest.slice(0, start)} ${rest.slice(end)}`,
    text,
  );
}

export const personTextsOf = (
  projectionStore: Pick<ProjectionStoreV2Shape, "getThreadRecords">,
  threadId: ThreadId,
): Effect.Effect<
  ReadonlyArray<string>,
  Effect.Error<ReturnType<ProjectionStoreV2Shape["getThreadRecords"]>>
> =>
  projectionStore
    .getThreadRecords(threadId, ["messages"], { messageRoles: ["user"] })
    .pipe(
      Effect.map(({ messages }) =>
        messages.filter(isPersonWritten).map((message) => withoutAssistantQuotes(message.text)),
      ),
    );
