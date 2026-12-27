import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  deriveThreadInUse,
  describeThreadInUse,
  isThreadInUse,
  threadInUseRetryTurn,
  type ThreadInUseRetry,
} from "@t3tools/client-runtime/state/thread-in-use";
import { MessageId, type EnvironmentId } from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { randomUUID } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { armLiveActivityForThread } from "../../state/threadRun.ts";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

/** apps/mobile's ThreadInUseCard: another process is writing to the thread's conversation. */
export function ThreadInUseCard(props: {
  readonly thread: EnvironmentThreadShell;
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
}) {
  return isThreadInUse(props.thread.runtime) ? <ThreadInUseCardContent {...props} /> : null;
}

function ThreadInUseCardContent(props: {
  readonly thread: EnvironmentThreadShell;
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const { thread, environmentId, canOperate } = props;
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
    const result = await runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, {
      environmentId,
      input: threadInUseRetryTurn(thread, retry, MessageId.make(randomUUID())),
    });
    setPending(false);
    if (result._tag === "Success") {
      armLiveActivityForThread({ environmentId, threadId: thread.id });
    } else if (!isAtomCommandInterrupted(result)) {
      setFailed(true);
    }
  }

  const { retry } = inUse;
  return (
    <View
      layout={{ gap: 4, padding: 12, borderWidth: 1 }}
      style={{
        background: theme.screen,
        borderColor: `${theme.warningForeground}40`,
        cornerRadius: 12,
      }}
    >
      <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
        {copy.title}
      </Text>
      {copy.details.map((line) => (
        <Text key={line} fontSize={14} color={theme.muted}>
          {line}
        </Text>
      ))}
      {retry ? (
        <Pressable
          onPress={() => void send(retry)}
          disabled={pending}
          layout={{ minHeight: 44, justifyContent: "center" }}
        >
          <Text fontSize={14} fontWeight="medium" color={pending ? theme.muted : theme.primary}>
            {copy.actionLabel}
          </Text>
        </Pressable>
      ) : null}
      {failed ? (
        <Text fontSize={14} color={theme.danger}>
          {m(msg("Could not resume thread."))}
        </Text>
      ) : null}
    </View>
  );
}
