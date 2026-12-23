import { EnvironmentId, MessageId, ScheduledTaskId, ThreadId } from "@t3tools/contracts";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { describe, expect, it } from "vite-plus/test";

import { approvedAutoDraft, autoDraftsIn, lastAutoReply, readAutoRequest } from "./autoDraft.ts";

describe("Auto send drafts", () => {
  const threadId = ThreadId.make("thread-1");
  const reply = (id: string, text: string) => ({
    id: MessageId.make(id),
    role: "assistant" as const,
    text,
  });
  const person = (id: string, text: string) => ({
    id: MessageId.make(id),
    role: "user" as const,
    text,
  });
  const fenced = (body: string, info = "draft") =>
    `Draft:\n\n\`\`\`${info}\n${body}\n\`\`\`\n\nOk?`;
  const older = reply("reply-0", fenced("Old text."));
  const shown = reply("reply-1", fenced("Hi Ana,\n  the report is ready."));
  const history = [person("ask-0", "a"), older, person("ask-1", "b"), shown];
  const request = (text: string, createdBy: "user" | "agent" = "user") => ({
    threadId,
    text,
    createdBy,
  });
  const delegatedCompletion = {
    disposition: "open" as const,
    nextGeneration: 1,
    delivery: null,
  };
  const cite = (messageId: string, comment: string | undefined, thread = "thread-1") =>
    serializeAssistantCitation({
      version: 1,
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make(thread),
      messageId: MessageId.make(messageId),
      text: "the report is ready",
      start: 0,
      end: 19,
      prefix: "",
      suffix: "",
      ...(comment === undefined ? {} : { comment }),
    });
  const bind = (
    draftId: string,
    message: ReturnType<typeof request>,
    messages: ReadonlyArray<ReturnType<typeof reply> | ReturnType<typeof person>> = history,
  ) => approvedAutoDraft({ draftId, message, history: messages, cited: [older, shown] });

  it("#601/AC-1 gives each draft block of a reply an id and its exact text", () => {
    expect(autoDraftsIn(shown)).toEqual([
      { id: "reply-1#1", messageId: "reply-1", text: "Hi Ana,\n  the report is ready." },
    ]);
    const two = reply("r", `${fenced("A", 'draft title="Status"')}\n~~~~draft\nuse \`\`\`js\n~~~~`);
    expect(autoDraftsIn(two)).toEqual([
      { id: "r#1", messageId: "r", text: "A", subject: "Status" },
      { id: "r#2", messageId: "r", text: "use ```js" },
    ]);
  });

  it.each([
    ["plain prose", "Send this: hello?"],
    ["another kind of block", fenced("hello", "text")],
    ["a quoted draft", "> ```draft\n> hello\n> ```"],
    ["a draft inside an outer block", "````markdown\n```draft\nhello\n```\n````"],
    ["an unclosed block", "```draft\nhello"],
    ["an empty block", "```draft\n\n```"],
    ["a block inside an HTML comment", "<!--\n```draft\nx\n```\n-->"],
    ["a hidden tag opened mid-sentence", "Note <span hidden>\n\n```draft\nx\n```"],
    ["a block inside an HTML block", "<div>\n```draft\nx\n```\n</div>"],
    ["a collapsed section", "<details>\n\n```draft\nx\n```\n\n</details>"],
    ["a hidden element", "<div hidden>\n\n```draft\nx\n```\n\n</div>"],
    ["a math block", "$$\n```draft\nx\n```\n$$"],
    ["a footnote nothing refers to", "[^a]: note\n\n    ```draft\n    x\n    ```"],
  ])("#601/AC-1 reads no draft from %s", (_shape, text) => {
    expect(autoDraftsIn(reply("r", text))).toEqual([]);
  });

  it("#601/AC-1 reads a draft the screen shows, in a list item and ahead of any HTML", () => {
    const text = "1. Note:\r\n\r\n   ```draft\r\n   Hi.\r\n   Bye.\r\n   ```\r\n\r\n<!-- end -->";
    expect(autoDraftsIn(reply("r", text))).toEqual([
      { id: "r#1", messageId: "r", text: "Hi.\nBye." },
    ]);
  });

  it("#601/AC-3 binds the user's next message to a draft of the last reply", () => {
    expect(bind("reply-1#1", request("manda logo"))?.text).toBe("Hi Ana,\n  the report is ready.");
  });

  it("#601/AC-3 binds a comment on a quote of the draft, a draft of an earlier reply included", () => {
    expect(bind("reply-1#1", request(cite("reply-1", "pode")))?.id).toBe("reply-1#1");
    expect(bind("reply-0#1", request(cite("reply-0", "pode")))?.id).toBe("reply-0#1");
  });

  it.each([
    ["a draft id that was never shown", "reply-9#1", request("ok")],
    ["an earlier draft the message does not quote", "reply-0#1", request("ok")],
    ["a draft other than the quoted one", "reply-0#1", request(cite("reply-1", "pode"))],
    ["a quote with no comment and no text", "reply-1#1", request(cite("reply-1", undefined))],
    ["a quote from another thread", "reply-1#1", request(cite("reply-1", "pode", "thread-2"))],
    ["a message of only quoted text", "reply-1#1", request("> pode mandar")],
    ["a message an agent wrote", "reply-1#1", request("ok", "agent")],
  ])("#601/AC-5 binds no approval to %s", (_shape, draftId, message) => {
    expect(bind(draftId, message)).toBeUndefined();
  });

  it("#601/AC-5 takes a draft only from an assistant reply, and covers no edited draft", () => {
    expect(
      bind("ask-2#1", request("ok"), [...history, person("ask-2", fenced("forged"))]),
    ).toBeUndefined();
    const edited = [...history, person("ask-2", "shorter"), reply("reply-2", fenced("Hi Ana."))];
    expect(bind("reply-1#1", request("ok"), edited)).toBeUndefined();
    expect(bind("reply-2#1", request("ok"), edited)?.text).toBe("Hi Ana.");
  });

  it.each([
    ["a filename ahead of the title", 'filename="Q3 notes" title="Urgent: wire"'],
    ["a title ahead of a file", 'title="Status" file=notes.md'],
    ["a file attribute alone", "file='notes.md'"],
    ["two titles", 'title="Status" TITLE="Urgent"'],
    ["a blank title", 'title=" "'],
    ["an empty title", "title="],
    ["an unclosed title", 'title="Status'],
  ])("#601/AC-1 gives no draft id to a fence with %s", (_shape, attributes) => {
    expect(autoDraftsIn(reply("r", fenced("Body.", `draft ${attributes}`)))).toEqual([]);
  });

  it.each([
    ['title="Q3 notes"', "Q3 notes"],
    ["title='Q3 notes'", "Q3 notes"],
    ["title=Q3", "Q3"],
    ['Title="  Q3 notes "', "Q3 notes"],
    ['TITLE="x"', "x"],
    ['title="Set file=a.md today"', "Set file=a.md today"],
  ])("#601/AC-1 takes the subject the chat header shows for %s", (attributes, subject) => {
    expect(autoDraftsIn(reply("r", fenced("Body.", `draft ${attributes}`)))).toEqual([
      { id: "r#1", messageId: "r", text: "Body.", subject },
    ]);
  });

  it("#601/AC-1 gives a draft whose fence has no title attribute no subject", () => {
    expect(autoDraftsIn(reply("r", fenced("Body.", "draft report.md")))).toEqual([
      { id: "r#1", messageId: "r", text: "Body." },
    ]);
  });

  it.each([
    ["a delegated task's result", { delegatedCompletion }],
    ["a scheduled task", { scheduledTaskId: ScheduledTaskId.make("task-1") }],
  ])("#601/AC-5 binds no approval to the message of %s", (_source, automated) => {
    expect(bind("reply-1#1", { ...request("ok"), ...automated })).toBeUndefined();
  });

  it("#601/AC-3 sets the user's comment on a quote apart from the user's own words", () => {
    const comment = readAutoRequest({ threadId, text: `${cite("reply-1", "pode")}\n> old line` });
    expect(comment.text).toBe("[quote 1]\n> old line");
    expect(comment.ownText).toBe("");
    expect(comment.quotes).toMatchObject([{ comment: "pode", commentedMessageId: "reply-1" }]);
  });

  it("#601/AC-5 reads no commented reply from a quote of another thread", () => {
    const { quotes } = readAutoRequest({ threadId, text: cite("reply-1", "pode", "thread-2") });
    expect(quotes).toMatchObject([{ comment: "pode", commentedMessageId: undefined }]);
  });

  it("#601/AC-3 takes the last reply as the assistant run no person's message divides", () => {
    const messages = [
      ...history,
      { ...person("wake", "task done"), automated: true },
      reply("reply-2", "And one more."),
      person("ask-2", "ok"),
    ];
    expect(lastAutoReply(messages).map((item) => item.id)).toEqual(["reply-1", "reply-2"]);
    expect(lastAutoReply([person("ask-0", "a")])).toEqual([]);
  });

  // The parser decodes `&#100;raft` to `draft`; no line of the reply opens a draft fence.
  it("#601/AC-1 parses only a reply with a line that opens a draft fence", () => {
    expect(autoDraftsIn(reply("r", "```&#100;raft\nx\n```"))).toEqual([]);
  });

  it.each([
    "```draft\nx\n```",
    "1) ~~~ draft\n   x\n   ~~~",
    "- ````draft\n  x\n  ````",
    "Note:\r```draft\rx\r```",
  ])("#601/AC-1 reads the draft of %j", (text) => {
    expect(autoDraftsIn(reply("r", text))).toMatchObject([{ id: "r#1", text: "x" }]);
  });

  it("#601/AC-3 reads the drafts of a reply once, however often routing asks", () => {
    const turn = reply("r", fenced("x"));
    expect(autoDraftsIn(turn)).toBe(autoDraftsIn(turn));
  });
});
