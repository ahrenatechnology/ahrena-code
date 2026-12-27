import type { EnvironmentId, RuntimeMode, ThreadId } from "@t3tools/contracts";
import { acceptVerificationUri } from "@t3tools/shared/machineAws";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { newMessageId } from "~/lib/utils";
import { useStableCallback } from "../../hooks/useStableCallback";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { useAwsConnections } from "../settings/useAwsConnections";
import { useSsmConnections } from "../settings/useSsmConnections";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import {
  latestToolConnectionFailure,
  ssmLinkForEnvironment,
  threadReconnectNeed,
  type ReconnectToolItem,
} from "./threadReconnect.logic";
import { threadReconnectBannerItem } from "./ThreadReconnectCard";

/** The fields of a thread's projected turn item this hook reads, whatever the provider. */
interface TurnItemRow {
  readonly item: {
    readonly id: string;
    readonly type: string;
    readonly output?: unknown;
    readonly exitCode?: number | undefined;
  };
}

/** The last tool result only: the scan stops at the first one from the end. */
const lastToolItems = (rows: ReadonlyArray<TurnItemRow>): ReconnectToolItem[] => {
  for (let index = rows.length - 1; index >= 0; index--) {
    const item = rows[index]?.item;
    if (item?.type === "dynamic_tool")
      return [{ id: item.id, type: "dynamic_tool", output: item.output }];
    if (item?.type === "command_execution") {
      return [
        {
          id: item.id,
          type: "command_execution",
          output: typeof item.output === "string" ? item.output : undefined,
          exitCode: item.exitCode,
        },
      ];
    }
  }
  return [];
};

/**
 * The thread's reconnect notice. The tunnel and AWS state come from the desktop bridge through
 * the same hooks Settings → Connections uses; a client without it gets the notice with no action.
 * Once a reconnect from the notice succeeds, the thread's agent is told so it continues.
 */
export function useThreadReconnect(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly rows: ReadonlyArray<TurnItemRow>;
  readonly httpBaseUrl: string | null;
  readonly runtimeMode: RuntimeMode;
  readonly canOperate: boolean;
}): ReadonlyArray<ComposerBannerStackItem> {
  const gt = useGT();
  const aws = useAwsConnections();
  const ssm = useSsmConnections(aws);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [dismissedFailureId, setDismissedFailureId] = useState<string | null>(null);
  const pendingReconnect = useRef<{
    threadId: ThreadId;
    connectionId: string;
    failureId: string | null;
  } | null>(null);
  const supported = typeof window.desktopBridge?.controlSsm === "function";

  const failure = latestToolConnectionFailure(lastToolItems(input.rows));
  const link = ssmLinkForEnvironment(ssm.state, input.httpBaseUrl);
  const openFailure = failure?.itemId === dismissedFailureId ? null : failure;
  const need = threadReconnectNeed({ failure: openFailure, link, nowMs: aws.nowMs });

  const { environmentId, threadId, runtimeMode, canOperate } = input;
  const healthy = link !== null && need === null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A click belongs to the thread it was made in; leaving that thread drops it.
  useEffect(() => {
    pendingReconnect.current = null;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- threadId is what triggers the drop, not a value it reads.
  }, [threadId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The reconnect ends in the desktop, which pushes its state; the message goes once the bound tunnel reads healthy.
  useEffect(() => {
    const pending = pendingReconnect.current;
    if (!healthy || pending === null) return;
    pendingReconnect.current = null;
    if (pending.threadId !== threadId || pending.connectionId !== link?.id) return;
    // A proactive card stopped no agent, so there is nobody to tell.
    if (pending.failureId === null || environmentId === null || !canOperate) return;
    void startTurn({
      environmentId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: gt`The connection is back. Continue where you stopped.`,
          attachments: [],
        },
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: "auto",
      },
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Runs on the health edge; the rest is read at that moment.
  }, [healthy]);

  const connectionId = need?.connectionId ?? null;
  const failureId = need?.failureId ?? null;
  const reconnect = useStableCallback((act: (id: string) => void) => {
    if (connectionId === null) return;
    pendingReconnect.current = threadId === null ? null : { threadId, connectionId, failureId };
    act(connectionId);
  });

  if (need === null) return [];
  const code = aws.state?.flow?.sessionId === need.sessionId ? aws.state?.flow?.deviceCode : null;
  // The URL becomes an href: only an AWS sign-in page the shared check accepts is shown.
  const deviceCode =
    code !== undefined && code !== null && acceptVerificationUri(code.verificationUri) !== null
      ? {
          userCode: code.userCode,
          verificationUri: code.verificationUri,
        }
      : null;
  return [
    threadReconnectBannerItem(
      {
        kind: need.kind,
        machineLabel: link?.label ?? null,
        deviceCode,
        busy: link?.state === "starting" || link?.state === "stopping",
        supported: supported && connectionId !== null,
        onSignInAndReconnect: () => reconnect(ssm.actions.onLoginAndStart),
        onReconnectTunnel: () => reconnect(ssm.actions.onReconnect),
        onDismiss:
          need.source === "tool-result" && need.failureId !== null
            ? () => setDismissedFailureId(need.failureId)
            : undefined,
      },
      gt,
    ),
  ];
}
