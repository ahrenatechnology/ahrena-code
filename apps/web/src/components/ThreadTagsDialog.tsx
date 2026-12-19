import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type TagCount,
  countThreadTags,
  suggestThreadTags,
  tagCaseVariant,
} from "@t3tools/client-runtime/state/thread-tags";
import {
  THREAD_TAG_MAX_LENGTH,
  type EnvironmentId,
  type ThreadId,
  threadTagProblem,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useQuietThreadShells, useThreadShell } from "../state/entities";
import { ThreadTagsDialogView, type ThreadTagProblem } from "./ThreadTagsDialogView";
import { toastManager } from "./ui/toast";

export type ThreadTagChange = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tag: string;
  readonly tagged: boolean;
};

export type SendThreadTagChange = (
  change: ThreadTagChange,
) => Promise<{ readonly ok: true } | { readonly ok: false; readonly error: unknown }>;

const EMPTY_TAGS: ReadonlyArray<string> = [];

/** Sends one change. A failure is logged as named fields, never as what the failure said. */
export async function sendThreadTagChange(
  send: SendThreadTagChange,
  change: ThreadTagChange,
): Promise<boolean> {
  const result = await send(change);
  if (result.ok) return true;
  console.warn("Failed to update thread tags.", {
    operation: "thread-tags-update",
    environmentId: change.environmentId,
    threadId: change.threadId,
    ...safeErrorLogAttributes(result.error),
  });
  return false;
}

/**
 * The tag editor's state: the draft and the tags whose change is in flight. A tag with a change in
 * flight is not sent twice. A failed change goes back to how it was, and the toast carries the
 * generic message only: what the failure said belongs to the log, not to the screen.
 */
export function ThreadTagsEditor(props: {
  tags: ReadonlyArray<string>;
  /** The tags other loaded chats of the environment use, with their counts. */
  otherTags: ReadonlyArray<TagCount>;
  /** Resolves to whether the change was saved. */
  save: (change: { readonly tag: string; readonly tagged: boolean }) => Promise<boolean>;
  onClose: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<ReadonlyArray<string>>(EMPTY_TAGS);
  const inFlight = useRef(new Set<string>());
  const value = draft.trim();
  const problem: ThreadTagProblem | null =
    value === ""
      ? null
      : (threadTagProblem(value) ?? (props.tags.includes(value) ? "already-has" : null));

  const change = async (tag: string, tagged: boolean) => {
    if (inFlight.current.has(tag) || props.tags.includes(tag) === tagged) return;
    inFlight.current.add(tag);
    setPending((current) => [...current, tag]);
    const saved = await props.save({ tag, tagged });
    inFlight.current.delete(tag);
    setPending((current) => current.filter((entry) => entry !== tag));
    if (saved) {
      if (tagged) setDraft((current) => (current.trim() === tag ? "" : current));
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Couldn't update tags`,
      description: gt`Check the connection and try again.`,
    });
  };

  return (
    <ThreadTagsDialogView
      tags={props.tags}
      pendingTags={pending}
      draft={draft}
      maxTagLength={THREAD_TAG_MAX_LENGTH}
      problem={problem}
      caseVariant={
        value === ""
          ? null
          : tagCaseVariant(value, [...props.tags, ...props.otherTags.map(({ tag }) => tag)])
      }
      suggestions={suggestThreadTags(props.otherTags, { draft, held: props.tags, pending })}
      onDraftChange={setDraft}
      onAddTag={(tag) => void change(tag, true)}
      onRemoveTag={(tag) => void change(tag, false)}
      onClose={props.onClose}
    />
  );
}

/**
 * The tag editor of one chat, on that chat's live tags. `send` is the write; the dialog closes if
 * the chat goes away while it is open.
 */
export function ThreadTagsDialog(props: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  send: SendThreadTagChange;
  close: () => void;
}) {
  const { environmentId, threadId, send, close } = props;
  const thread = useThreadShell(scopeThreadRef(environmentId, threadId));
  const threads = useQuietThreadShells();
  const exists = thread !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the window owned by the host when the chat leaves the store
  useEffect(() => {
    if (!exists) close();
  }, [exists, close]);
  if (!thread) return null;
  const otherTags = countThreadTags(
    threads.filter((other) => other.environmentId === environmentId && other.id !== threadId),
  );
  return (
    <ThreadTagsEditor
      tags={thread.tags ?? EMPTY_TAGS}
      otherTags={otherTags}
      save={({ tag, tagged }) =>
        sendThreadTagChange(send, { environmentId, threadId, tag, tagged })
      }
      onClose={close}
    />
  );
}
