// The messages Auto drafts for the user to send, and the two deterministic anti-forgery checks on an
// approval: who it comes from and which draft it names. Whether it approves is the model's judgment.
import type {
  AssistantCitation,
  AutoSendDraft,
  MessageId,
  OrchestrationV2ConversationMessage,
  ThreadId,
} from "@t3tools/contracts";
import { collectAssistantCitations } from "@t3tools/shared/assistantCitations";
import { chatMarkdownShownCodeBlocks } from "@t3tools/shared/markdownPipeline";

export interface AutoDraft extends AutoSendDraft {
  readonly messageId: MessageId;
}

export interface AutoHistoryMessage {
  readonly id?: MessageId | undefined;
  readonly role: string;
  readonly text: string;
  /** A user-role message no person wrote: a notification, a completion wake, another agent. */
  readonly automated?: boolean | undefined;
}

type Authorship = Pick<OrchestrationV2ConversationMessage, "createdBy"> &
  Partial<
    Pick<
      OrchestrationV2ConversationMessage,
      "delegatedCompletion" | "notification" | "scheduledTaskId"
    >
  >;

/** Written by a person: not by an agent, and not a notification, delegated completion or scheduled task. */
export function isWrittenByPerson(message: Authorship): boolean {
  return (
    message.createdBy === "user" &&
    message.delegatedCompletion === undefined &&
    message.notification === undefined &&
    message.scheduledTaskId === undefined
  );
}

// The attributes the chat header takes a block's title from (web `extractFenceTitle`), each with its
// whole value so that nothing inside a quoted one counts as another attribute.
const FENCE_TITLE_ATTRIBUTE = /(?:^|\s)(title|file(?:name)?)=("[^"]*"|'[^']*'|\S*)/gi;
const FENCE_TITLE_VALUE = /^(?:"(?!\s*")([^"]+)"|'(?!\s*')([^']+)'|([^\s"']\S*))/;

// The subject of a draft fence. Null when the header could show another title than the send would
// carry, or a blank one: that block is not a draft that can be sent.
function draftSubject(meta: string): string | null | undefined {
  const [attribute, ...others] = meta.matchAll(FENCE_TITLE_ATTRIBUTE);
  if (attribute === undefined) return undefined;
  if (others.length > 0 || attribute[1]?.toLowerCase() !== "title") return null;
  const value = FENCE_TITLE_VALUE.exec(attribute[2] ?? "");
  return (value?.[1] ?? value?.[2] ?? value?.[3])?.trim() || null;
}

// Only skips parsing a reply with no line that opens a draft fence: it never adds a draft, and says
// nothing about approval.
const DRAFT_FENCE_LINE = /(^|[\r\n])[ \t>*+\-\d.)]*(`{3,}|~{3,})[ \t]*draft\b/;

// Routing asks for the same reply's drafts more than once.
const draftsByMessage = new WeakMap<object, ReadonlyArray<AutoDraft>>();

/**
 * The drafts one of Auto's replies shows: each sendable `draft` block the screen is certain to show,
 * numbered in order.
 */
export function autoDraftsIn(message: {
  readonly id?: MessageId | undefined;
  readonly text: string;
}): ReadonlyArray<AutoDraft> {
  const messageId = message.id;
  if (messageId === undefined || !DRAFT_FENCE_LINE.test(message.text)) return [];
  const known = draftsByMessage.get(message);
  if (known !== undefined) return known;
  const drafts = chatMarkdownShownCodeBlocks(message.text)
    .flatMap(({ lang, meta, text }) => {
      const subject = draftSubject(meta);
      if (lang !== "draft" || text.trim() === "" || subject === null) return [];
      return [{ text, ...(subject === undefined ? {} : { subject }) }];
    })
    .map((draft, index) => ({ id: `${messageId}#${index + 1}`, messageId, ...draft }));
  draftsByMessage.set(message, drafts);
  return drafts;
}

/** Auto's last reply: the latest run of assistant messages that no person's message divides. */
export function lastAutoReply<Message extends AutoHistoryMessage>(
  history: ReadonlyArray<Message>,
): ReadonlyArray<Message> {
  const written = history.filter((message) => message.automated !== true);
  const end = written.findLastIndex((message) => message.role === "assistant");
  if (end === -1) return [];
  const start = written.slice(0, end).findLastIndex((message) => message.role !== "assistant");
  return written.slice(start + 1, end + 1);
}

interface AutoRequest {
  /** The message with each quote replaced by its `[quote n]` marker. */
  readonly text: string;
  /** What is left without the markers and the plain `>` quotes: the person's own words. */
  readonly ownText: string;
  readonly quotes: ReadonlyArray<{
    readonly citation: AssistantCitation;
    readonly comment: string;
    readonly commentedMessageId: MessageId | undefined;
  }>;
}

/** The user's message apart from its quotes of assistant replies. */
export function readAutoRequest(message: {
  readonly text: string;
  readonly threadId?: ThreadId | undefined;
}): AutoRequest {
  let text = "";
  let cursor = 0;
  const quotes = collectAssistantCitations(message.text).map((match, index) => {
    text += `${message.text.slice(cursor, match.start)}[quote ${index + 1}]`;
    cursor = match.end;
    const { citation } = match;
    const comment = citation.comment?.trim() ?? "";
    return {
      citation,
      comment,
      // Only a comment on a reply of this thread can approve one of its drafts.
      commentedMessageId:
        comment !== "" && citation.threadId === message.threadId ? citation.messageId : undefined,
    };
  });
  text += message.text.slice(cursor);
  const ownText = text
    .replace(/\[quote \d+\]/g, "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n")
    .trim();
  return { text, ownText, quotes };
}

/**
 * The draft an approval the router reported binds to, or undefined. The approval comes from a
 * person's own message, and it names a draft Auto showed: one of its last reply for the person's own
 * words, or one the person commented on.
 */
export function approvedAutoDraft(input: {
  readonly draftId: string;
  readonly message: Authorship & { readonly text: string; readonly threadId: ThreadId };
  /** The thread's messages before this one, oldest first. */
  readonly history: ReadonlyArray<AutoHistoryMessage>;
  /** The replies the message quotes, which may be older than the history. */
  readonly cited: ReadonlyArray<AutoHistoryMessage>;
}): AutoDraft | undefined {
  const { draftId, message, history, cited } = input;
  if (!isWrittenByPerson(message)) return undefined;
  // The id names its reply, so no other reply is parsed.
  const repliedId = draftId.slice(0, draftId.lastIndexOf("#"));
  const replied = [...history, ...cited].find(
    (item) => item.role === "assistant" && item.id === repliedId,
  );
  const draft = replied && autoDraftsIn(replied).find((item) => item.id === draftId);
  if (draft === undefined) return undefined;
  const { ownText, quotes } = readAutoRequest(message);
  if (quotes.some((quote) => quote.commentedMessageId === draft.messageId)) return draft;
  const inLastReply = lastAutoReply(history).some((item) => item.id === draft.messageId);
  return ownText !== "" && inLastReply ? draft : undefined;
}
