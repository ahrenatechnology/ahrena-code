import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  deriveThreadInUse,
  describeThreadInUse,
  isThreadInUse,
  threadInUseRetryTurn,
  type ThreadInUseRetry,
} from "@t3tools/client-runtime/state/thread-in-use";
import { MessageId, type EnvironmentId } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { uuidv4 } from "../../lib/uuid";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/** Above the composer while another process is writing to the thread's conversation. */
export function ThreadInUseCard(props: {
  thread: EnvironmentThreadShell;
  environmentId: EnvironmentId;
  canOperate: boolean;
}) {
  return isThreadInUse(props.thread.runtime) ? <ThreadInUseCardContent {...props} /> : null;
}

function ThreadInUseCardContent({
  thread,
  environmentId,
  canOperate,
}: {
  thread: EnvironmentThreadShell;
  environmentId: EnvironmentId;
  canOperate: boolean;
}) {
  const m = useMessages();
  const startTurn = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const detail = useAtomValue(
    environmentThreadDetails.threadAtom({ environmentId, threadId: thread.id }),
  );
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const inUse = detail ? deriveThreadInUse(detail.projection, thread.runtime, canOperate) : null;
  if (inUse === null) return null;
  const since = inUse.holder?.since
    ? new Date(inUse.holder.since).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : null;
  const copy = describeThreadInUse(inUse.holder, since, m, inUse.retry !== null);

  async function send(retry: ThreadInUseRetry) {
    setPending(true);
    setFailed(false);
    const result = await startTurn({
      environmentId,
      input: threadInUseRetryTurn(thread, retry, MessageId.make(uuidv4())),
    });
    setPending(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setFailed(true);
    }
  }

  const { retry } = inUse;
  return (
    <View
      accessibilityRole="alert"
      className="mx-3 mb-2 gap-1 rounded-xl border border-warning-foreground/25 bg-screen p-3"
    >
      <Text className="text-sm font-ahrena-medium text-foreground">{copy.title}</Text>
      {copy.details.map((line) => (
        <Text key={line} className="text-sm text-foreground-muted">
          {line}
        </Text>
      ))}
      {retry ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: pending }}
          disabled={pending}
          onPress={() => void send(retry)}
          className="-mb-3 -mt-2 min-h-11 justify-center self-start active:opacity-70"
        >
          <Text
            className={
              pending
                ? "text-sm font-ahrena-medium text-foreground-muted"
                : "text-sm font-ahrena-medium text-primary"
            }
          >
            {copy.actionLabel}
          </Text>
        </Pressable>
      ) : null}
      {failed ? (
        <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
          {m(msg("Could not resume thread."))}
        </Text>
      ) : null}
    </View>
  );
}
