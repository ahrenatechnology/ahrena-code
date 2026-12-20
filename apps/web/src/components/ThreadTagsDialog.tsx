import { errorDisplayMessage, safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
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
import { useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";

import { randomUUID } from "../lib/utils";
import { useQuietThreadShells, useThreadShell } from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { DialogWindow } from "./DialogWindow";
import { ThreadTagsDialogView, type ThreadTagProblem } from "./ThreadTagsDialogView";
import { toastManager } from "./ui/toast";

export type ThreadTagChange = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tag: string;
  readonly tagged: boolean;
};

export type ThreadTagSaveResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: unknown };

export type SendThreadTagChange = (change: ThreadTagChange) => Promise<ThreadTagSaveResult>;

const EMPTY_TAGS: ReadonlyArray<string> = [];
const SAVED_TAG_GRACE_MS = 3000;

type TagChange = { readonly tag: string; readonly tagged: boolean };

/** Sends one change. A failure is logged as named fields, never as what the failure said. */
export async function sendThreadTagChange(
  send: SendThreadTagChange,
  change: ThreadTagChange,
): Promise<ThreadTagSaveResult> {
  const result = await send(change);
  if (!result.ok) {
    console.warn("Failed to update thread tags.", {
      operation: "thread-tags-update",
      environmentId: change.environmentId,
      threadId: change.threadId,
      ...safeErrorLogAttributes(result.error),
    });
  }
  return result;
}

/**
 * A change stays pending until the live tags show it, so a chip neither blinks nor is sent twice;
 * one the chat never reports is let go after a grace period. A failed add puts its draft back
 * only into an empty input.
 */
export function ThreadTagsEditor(props: {
  tags: ReadonlyArray<string>;
  /** The tags other loaded chats of the environment use, with their counts. */
  otherTags: ReadonlyArray<TagCount>;
  save: (change: TagChange) => Promise<ThreadTagSaveResult>;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [draft, setDraft] = useState("");
  const [changes, setChanges] = useState<ReadonlyArray<TagChange>>([]);
  const inFlight = useRef(new Set<string>());
  const pending = changes
    .filter((entry) => props.tags.includes(entry.tag) !== entry.tagged)
    .map((entry) => entry.tag);
  const value = draft.trim();
  const problem: ThreadTagProblem | null =
    value === ""
      ? null
      : (threadTagProblem(value) ?? (props.tags.includes(value) ? "already-has" : null));

  const change = async (tag: string, tagged: boolean) => {
    if (inFlight.current.has(tag) || pending.includes(tag) || props.tags.includes(tag) === tagged)
      return;
    inFlight.current.add(tag);
    const entry = { tag, tagged };
    setChanges((current) => [...current.filter((other) => other.tag !== tag), entry]);
    const cleared = tagged && draft.trim() === tag;
    if (cleared) setDraft("");
    const result = await props.save(entry);
    inFlight.current.delete(tag);
    const release = () => setChanges((current) => current.filter((other) => other !== entry));
    if (result.ok) {
      setTimeout(release, SAVED_TAG_GRACE_MS);
      return;
    }
    release();
    if (cleared) setDraft((current) => (current === "" ? tag : current));
    toastManager.add({
      type: "error",
      title: gt`Couldn't update tags`,
      description: errorDisplayMessage(result.error, m) ?? gt`Check the connection and try again.`,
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
function ThreadTagsDialog(props: {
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

type Request = {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
};

const useRequest = create<{ request: Request | null }>(() => ({ request: null }));

export function openThreadTagsDialog(thread: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  useRequest.setState({ request: { ...thread, key: randomUUID() } });
}

/** A save that failed. What the server said stays; an interrupt has nothing to say. */
export function threadTagSaveResult(
  result: AtomCommandResult<unknown, unknown>,
): ThreadTagSaveResult {
  if (result._tag !== "Failure") return { ok: true };
  // A dropped connection interrupts the command; its text is English machinery, not a message.
  return {
    ok: false,
    error: isAtomCommandInterrupted(result) ? undefined : squashAtomCommandFailure(result),
  };
}

function useSendThreadTagChange(): SendThreadTagChange {
  const setTag = useOrchestrationCommand(threadEnvironment.setTag, { reportFailure: false });
  return async ({ environmentId, threadId, tag, tagged }) => {
    return threadTagSaveResult(await setTag({ environmentId, input: { threadId, tag, tagged } }));
  };
}

function ThreadTagsDialogForRequest(props: { request: Request; close: () => void }) {
  const send = useSendThreadTagChange();
  return (
    <ThreadTagsDialog
      environmentId={props.request.environmentId}
      threadId={props.request.threadId}
      send={send}
      close={props.close}
    />
  );
}

export function ThreadTagsDialogHost() {
  const request = useRequest((s) => s.request);
  if (!request) return null;
  const close = () => {
    if (useRequest.getState().request === request) useRequest.setState({ request: null });
  };
  return (
    <DialogWindow key={request.key} onWindowClosed={close}>
      <ThreadTagsDialogForRequest request={request} close={close} />
    </DialogWindow>
  );
}
