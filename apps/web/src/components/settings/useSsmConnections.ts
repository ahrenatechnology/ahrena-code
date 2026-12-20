import type {
  DesktopAwsState,
  DesktopSsmAction,
  DesktopSsmConnectionConfig,
  DesktopSsmProblem,
  DesktopSsmState,
} from "@t3tools/contracts";
import { msg, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatShortTimestamp } from "../../timestampFormat";
import { toastManager } from "../ui/toast";
import type {
  AwsSectionActions,
  AwsSectionView,
  SsmImportPanel,
  SsmSectionActions,
  SsmSectionView,
} from "./connectionsView";
import { scrollToSettingsTarget } from "./settingsLayout";
import {
  configFromDraft,
  idFromName,
  importPanelFrom,
  mapSsmState,
  openTunnelIds,
} from "./SsmConnections.logic";

const SLOW_TICK_MS = 30_000;
const JOB_TICK_MS = 1_000;

/** Two sends of the same action on the same connection are one; the key says which. */
const keyOf = (action: DesktopSsmAction): string =>
  "id" in action ? `${action.action}:${action.id}` : `${action.action}:${action.config.id}`;

const hasRunningJob = (state: DesktopSsmState | null): boolean =>
  state?.connections.some((connection) => connection.job?.state === "running") ?? false;

const hasUpTunnel = (state: DesktopSsmState | null): boolean =>
  state?.connections.some((connection) => connection.state === "up") ?? false;

/**
 * The state layer of the SSM section. The AWS state comes from the caller, which subscribes once
 * for both sections. A failed call shows a fixed string, never what the desktop answered with.
 */
export function useSsmConnections(aws: {
  readonly state: DesktopAwsState | null;
  readonly view: AwsSectionView | null;
  readonly actions: AwsSectionActions;
}): {
  readonly view: SsmSectionView | null;
  readonly state: DesktopSsmState | null;
  readonly actions: SsmSectionActions;
  /** Stops every open tunnel of an AWS session; resolves to whether all of them stopped. */
  readonly stopTunnelsOf: (sessionName: string) => Promise<boolean>;
} {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [state, setState] = useState<DesktopSsmState | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [proxyLines, setProxyLines] = useState<Readonly<Record<string, string>>>({});
  const [importPanel, setImportPanel] = useState<SsmImportPanel>({ status: "no-file" });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const revision = useRef(0);
  const inFlight = useRef(new Set<string>());
  const readFailing = useRef(false);
  const latest = useRef<DesktopSsmState | null>(null);
  const { copyToClipboard } = useCopyToClipboard<void>({
    target: {
      target: "ssm-proxy-command",
      unavailableMessage: msg("Clipboard API is unavailable while copying the ProxyCommand line."),
      failureMessage: msg("Failed to copy the ProxyCommand line to the clipboard."),
    },
    onError: () => {
      toastManager.add({ type: "error", title: gt`Could not copy the line` });
    },
  });

  const accept = (value: DesktopSsmState) => {
    readFailing.current = false;
    latest.current = value;
    setReadFailed(false);
    setState(value);
    setNowMs(Date.now());
  };
  const reportUnreachable = () => {
    toastManager.add({ type: "error", title: gt`Could not reach the desktop app.` });
  };
  // One toast per failure: a read that fails again while the row is already shown adds none.
  const reportReadFailed = () => {
    if (!readFailing.current) reportUnreachable();
    readFailing.current = true;
    setReadFailed(true);
  };
  const problemTitles: Record<DesktopSsmProblem, string> = {
    busy: gt`Another action is running on this connection.`,
    "unknown-connection": gt`This connection no longer exists.`,
    "connection-exists": gt`A connection with that name already exists.`,
    "too-many-connections": gt`You can keep up to 64 connections.`,
    "port-conflict": gt`Another connection already uses one of those ports on this Mac.`,
    "unknown-session": gt`That AWS session no longer exists.`,
    "not-allowed": gt`That action is not available for this connection now.`,
    "storage-unavailable": gt`Could not save the SSM connections on this computer.`,
  };

  /** Reads the desktop's state; a push that arrives meanwhile wins over the answer. */
  const read = (live: () => boolean) => {
    const initial = revision.current;
    void window.desktopBridge?.getSsmState?.().then(
      (value) => {
        if (live() && revision.current === initial) accept(value);
      },
      () => {
        if (live()) reportReadFailed();
      },
    );
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native tunnel actions also originate in the tray; subscribe while this panel is mounted and ignore a cached read overtaken by an event.
  useEffect(() => {
    let disposed = false;
    const unsubscribe = window.desktopBridge?.onSsmState?.((value) => {
      revision.current++;
      if (!disposed) accept(value);
    });
    read(() => !disposed);
    return () => {
      disposed = true;
      unsubscribe?.();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The subscription is made once per mount; `accept` and `read` only call state setters, refs and the toast manager.
  }, []);

  const jobRunning = hasRunningJob(state);
  const tunnelUp = hasUpTunnel(state);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The step timers and the time left read the clock, which only a timer moves; an open tunnel's ports are read again on the slow tick.
  useEffect(() => {
    const timer = setInterval(
      () => {
        setNowMs(Date.now());
        if (!jobRunning && tunnelUp) {
          void window.desktopBridge?.refreshSsmState?.().then(
            (value) => accept(value),
            () => undefined,
          );
        }
      },
      jobRunning ? JOB_TICK_MS : SLOW_TICK_MS,
    );
    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `accept` only calls state setters and a ref.
  }, [jobRunning, tunnelUp]);

  /** Sends one action and keeps the answer. Resolves to the answer, or null when nothing was sent. */
  const send = async (action: DesktopSsmAction): Promise<DesktopSsmState | null> => {
    const bridge = window.desktopBridge;
    const key = keyOf(action);
    if (inFlight.current.has(key) || !bridge?.controlSsm) return null;
    inFlight.current.add(key);
    const initial = revision.current;
    let value: DesktopSsmState;
    try {
      value = await bridge.controlSsm(action);
    } catch {
      inFlight.current.delete(key);
      reportUnreachable();
      return null;
    }
    inFlight.current.delete(key);
    if (revision.current === initial) accept(value);
    if (value.problem !== null) {
      toastManager.add({ type: "error", title: problemTitles[value.problem] });
    }
    return value;
  };

  /** Asks the desktop for the ProxyCommand line of a saved connection; null when it has none. */
  const askProxyLine = async (config: DesktopSsmConnectionConfig): Promise<string | null> => {
    try {
      const result = await window.desktopBridge?.importSsmSshConfig?.({
        sessionId: config.sessionId,
        region: config.region,
      });
      const line = result?.proxyCommand ?? null;
      if (line !== null) setProxyLines((current) => ({ ...current, [config.id]: line }));
      return line;
    } catch {
      return null;
    }
  };

  const configOf = (id: string): DesktopSsmConnectionConfig | undefined =>
    latest.current?.connections.find((connection) => connection.config.id === id)?.config;

  const stopTunnelsOf = async (sessionName: string): Promise<boolean> => {
    for (const id of openTunnelIds(latest.current, sessionName)) {
      const answer = await send({ action: "stop", id });
      if (answer === null || answer.problem !== null) return false;
    }
    return true;
  };

  const actions: SsmSectionActions = {
    onStart: (id) => void send({ action: "start", id }),
    onStop: (id) => void send({ action: "stop", id }),
    onReconnect: (id) => void send({ action: "reconnect", id }),
    onLoginAndStart: (id) => void send({ action: "login-and-start", id }),
    onSignInOnly: (sessionName) => aws.actions.onSignIn(sessionName),
    onCancelJob: (id) => void send({ action: "cancel", id }),
    onSave: async ({ id, draft, imported }) => {
      const taken = latest.current?.connections.map((connection) => connection.config.id) ?? [];
      const config = configFromDraft(draft, id ?? idFromName(draft.name, taken));
      if (config === null) {
        toastManager.add({ type: "error", title: gt`Could not save the connection.` });
        return false;
      }
      const answer = await send(
        id === null
          ? { action: "save-connection", config }
          : { action: "update-connection", config },
      );
      if (answer === null || answer.problem !== null) return false;
      if (imported && config.kind === "ssh-over-ssm") await askProxyLine(config);
      return true;
    },
    onRemove: (id) => {
      const config = configOf(id);
      if (config === undefined) return;
      void stopTunnelsOf(config.sessionId).then((stopped) => {
        if (stopped) void send({ action: "remove-connection", id });
      });
    },
    onReload: () => {
      readFailing.current = false;
      read(() => true);
    },
    onOpenImport: () => {
      const session = aws.state?.sessions[0];
      if (session === undefined) return;
      setImportPanel({ status: "reading" });
      void (async () => {
        try {
          const result = await window.desktopBridge?.importSsmSshConfig?.({
            sessionId: session.id,
            region: session.setup.region,
          });
          setImportPanel(result === undefined ? { status: "unreadable" } : importPanelFrom(result));
        } catch {
          setImportPanel({ status: "unreadable" });
        }
      })();
    },
    onCopyProxyCommand: (id) => {
      const config = configOf(id);
      if (config === undefined) return;
      void (async () => {
        const line = proxyLines[id] ?? (await askProxyLine(config));
        if (line === null) {
          toastManager.add({ type: "error", title: gt`Could not build the ProxyCommand line.` });
          return;
        }
        copyToClipboard(line, undefined);
        toastManager.add({ type: "success", title: gt`Line copied` });
      })();
    },
    onDismissProxyCommand: (id) =>
      setProxyLines((current) =>
        Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)),
      ),
    onGoToAws: () => scrollToSettingsTarget("connections-aws"),
    onSignInActions: {
      onOpenBrowser: aws.actions.onOpenBrowser,
      onCopyCode: aws.actions.onCopyCode,
      onSelectAccount: aws.actions.onSelectAccount,
      onChooseAccountAndRole: aws.actions.onChooseAccountAndRole,
    },
  };

  const view =
    state === null && !readFailed
      ? null
      : mapSsmState(state, {
          nowMs,
          formatTime: (iso) => formatShortTimestamp(iso, timestampFormat),
          aws: aws.state,
          awsView: aws.view,
          proxyLines,
          importPanel,
          readFailed,
        });
  return { view, state, actions, stopTunnelsOf };
}
