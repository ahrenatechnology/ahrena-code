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
  SsmMachineSearchView,
  SsmSectionActions,
  SsmSectionView,
} from "./connectionsView";
import { scrollToSettingsTarget } from "./settingsLayout";
import {
  configFromDraft,
  idFromName,
  importPanelFrom,
  machineSearchViewOf,
  mapSsmState,
  stopActionsOf,
} from "./SsmConnections.logic";

const SLOW_TICK_MS = 30_000;
const JOB_TICK_MS = 1_000;

/** Two sends of the same action on the same connection are one; the key says which. */
const keyOf = (action: DesktopSsmAction): string =>
  "id" in action ? `${action.action}:${action.id}` : `${action.action}:${action.config.id}`;

const failedSearch: SsmMachineSearchView = { status: "failed", reason: "failed" };

const hasRunningJob = (state: DesktopSsmState | null): boolean =>
  (state?.connections.some((connection) => connection.job?.state === "running") ?? false) ||
  (state?.machines?.some((machine) => machine.job?.state === "running") ?? false);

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
  /**
   * Stops what an AWS session still runs: cancels a start or login in progress and stops each
   * tunnel that is up. Resolves to whether every one of them was accepted.
   */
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
    // The write settles after `copyToClipboard` returns: each toast waits for its own outcome.
    onCopy: () => {
      toastManager.add({ type: "success", title: gt`Line copied` });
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The step timers and the time spans read the clock, which only a timer moves. The desktop probes a live tunnel's ports itself and pushes each result.
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), jobRunning ? JOB_TICK_MS : SLOW_TICK_MS);
    return () => clearInterval(timer);
  }, [jobRunning]);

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
    const bridge = window.desktopBridge;
    // A desktop without the SSM bridge holds no SSM tunnel: signing out of AWS goes on.
    if (!bridge?.getSsmState) return true;
    let current = latest.current;
    if (current === null) {
      // The state was never read (the first read is pending or failed): read it before deciding nothing runs.
      const initial = revision.current;
      let value: DesktopSsmState;
      try {
        value = await bridge.getSsmState();
      } catch {
        reportUnreachable();
        return false;
      }
      if (revision.current === initial) accept(value);
      current = latest.current ?? value;
    }
    for (const action of stopActionsOf(current, sessionName)) {
      const answer = await send(action);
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
    onSearchMachines: async ({ session, region }) => {
      const entry = aws.state?.sessions.find((candidate) => candidate.id === session);
      try {
        const result =
          entry === undefined
            ? undefined
            : await window.desktopBridge?.searchSsmMachines?.({ sessionId: entry.id, region });
        return result === undefined ? failedSearch : machineSearchViewOf(result);
      } catch {
        return failedSearch;
      }
    },
    // The desktop interrupts the connection's own job and tunnel before it forgets it; the
    // other connections of the session keep running.
    onRemove: (id) => void send({ action: "remove-connection", id }),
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
          canSearchMachines: typeof window.desktopBridge?.searchSsmMachines === "function",
        });
  return { view, state, actions, stopTunnelsOf };
}
