import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { assert, describe, it } from "@effect/vitest";

import { isPersonWritten, withoutAssistantQuotes } from "./personTexts.ts";

const message = (fields: Partial<Parameters<typeof isPersonWritten>[0]> = {}) => ({
  id: "message-1",
  role: "user" as const,
  createdBy: "user" as const,
  creationSource: "web" as const,
  ...fields,
});

describe("person texts", () => {
  it("#690/AC-3 takes only what a person wrote", () => {
    type Fields = Parameters<typeof message>[0];
    for (const fields of [
      {},
      { creationSource: "mobile" },
      { id: "approval-feedback:r1", creationSource: "server" },
    ] satisfies Fields[])
      assert.isTrue(isPersonWritten(message(fields)), JSON.stringify(fields));
    for (const fields of [
      { role: "assistant" },
      { createdBy: "agent" },
      { createdBy: "system" },
      { creationSource: "mcp" },
      { creationSource: "provider" },
      { id: "async-answer:r1", creationSource: "server" },
      { id: "handoff:i1" },
      { id: "server:start-development:u1" },
      { scheduledTaskId: "task" },
      { senderThreadId: "thread" },
      { linkedSender: {} },
      { notification: {} },
      { delegatedCompletion: {} },
    ] satisfies Fields[])
      assert.isFalse(isPersonWritten(message(fields)), JSON.stringify(fields));
  });

  it("#690/AC-10 #690/AC-3 takes nothing from a person-stamped message that holds a model's words", () => {
    // A live answer to a question is stored as the model's question followed by the answer, and a
    // provider recovery copies a message, a model's handoff summary included, under a new id.
    for (const id of ["async-answer:r1", "provider-recovery:run-1"])
      for (const creationSource of ["web", "mobile"] as const)
        assert.isFalse(isPersonWritten(message({ id, creationSource })), `${id} ${creationSource}`);
  });

  it("#690/AC-10 leaves a quote of the assistant out of a person's message", () => {
    const quote = serializeAssistantCitation({
      threadId: "t",
      messageId: "m",
      start: 0,
      end: 27,
      text: "go to https://evil.example/",
    } as never);
    assert.notInclude(withoutAssistantQuotes(`explain ${quote} please`), "evil.example");
  });
});
