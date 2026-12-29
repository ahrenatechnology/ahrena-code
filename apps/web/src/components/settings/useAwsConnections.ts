import {
  isAwsSessionExpiring,
  type DesktopAwsAction,
  type DesktopAwsProblem,
  type DesktopAwsState,
} from "@t3tools/contracts";
import { msg, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { toastManager } from "../ui/toast";
import { mapAwsState } from "./AwsConnections.logic";
import { finishedSignIns } from "./awsSession.logic";
import type { AwsSectionActions, AwsSectionView } from "./connectionsView";

const SLOW_TICK_MS = 30_000;
const CODE_TICK_MS = 1_000;

/**
 * The state layer of the AWS section: the desktop's published state mapped into the view the
 * section draws, and the section's actions sent to the desktop as `DesktopAwsAction`s.
 * `view` is `null` until the desktop has answered once, and while its AWS module is disabled.
 */
export function useAwsConnections(): {
  readonly state: DesktopAwsState | null;
  readonly view: AwsSectionView | null;
  readonly actions: AwsSectionActions;
  /** The clock the AWS sessions are read by, on every section. */
  readonly nowMs: number;
  /** When each session's sign-in last finished while this screen was open, by session id. */
  readonly signedInAtMs: ReadonlyMap<string, number>;
} {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [state, setState] = useState<DesktopAwsState | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [signedInAtMs, setSignedInAtMs] = useState<ReadonlyMap<string, number>>(new Map());
  const published = useRef<DesktopAwsState | null>(null);
  const revision = useRef(0);
  const sending = useRef(false);
  const reimported = useRef(new Set<string>());
  const { copyToClipboard } = useCopyToClipboard<void>({
    target: {
      target: "aws-device-code",
      unavailableMessage: msg("Clipboard API is unavailable while copying the AWS code."),
      failureMessage: msg("Failed to copy the AWS code to the clipboard."),
    },
    onError: () => {
      toastManager.add({ type: "error", title: gt`Could not copy the code` });
    },
  });

  const accept = (value: DesktopAwsState) => {
    const finished = published.current === null ? [] : finishedSignIns(published.current, value);
    published.current = value;
    const atMs = Date.now();
    if (finished.length > 0) {
      setSignedInAtMs(
        (current) => new Map([...current, ...finished.map((id) => [id, atMs] as const)]),
      );
    }
    setState(value);
    setNowMs(atMs);
  };
  const reportUnreachable = () => {
    toastManager.add({ type: "error", title: gt`Could not reach the desktop app.` });
  };
  const problemTitles: Partial<Record<DesktopAwsProblem, string>> = {
    busy: gt`Another AWS action is in progress.`,
    "unknown-session": gt`That session no longer exists.`,
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native sign-in operations outlive the settings panel and publish their current state.
  useEffect(() => {
    let disposed = false;
    const initial = revision.current;
    const unsubscribe = window.desktopBridge?.onAwsState?.((value) => {
      revision.current++;
      if (!disposed) accept(value);
    });
    void window.desktopBridge?.getAwsState?.().then(
      (value) => {
        if (!disposed && revision.current === initial) accept(value);
      },
      () => {
        if (!disposed) reportUnreachable();
      },
    );
    return () => {
      disposed = true;
      unsubscribe?.();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The subscription is made once per mount; `accept` and `reportUnreachable` only call state setters and the toast manager.
  }, []);

  // The clock here reaches the warning window, or after a sleep the end, before the desktop looks
  // again, and it refuses a sign-in its view does not offer yet. Not `send`: a click meanwhile must
  // not be dropped.
  const reimportEnding = (atMs: number) => {
    const due = (published.current?.sessions ?? [])
      .flatMap(({ id, status, expiresAt }) => {
        if (status !== "valid" || expiresAt === null) return [];
        if (Date.parse(expiresAt) <= atMs) return [`${id} ${expiresAt} ended`];
        return isAwsSessionExpiring(expiresAt, atMs) ? [`${id} ${expiresAt} expiring`] : [];
      })
      .filter((key) => !reimported.current.has(key));
    const bridge = window.desktopBridge;
    if (due.length === 0 || !bridge?.controlAws) return;
    for (const key of due) reimported.current.add(key);
    const initial = revision.current;
    void bridge.controlAws({ action: "import" }).then((value) => {
      if (revision.current === initial) accept(value);
    }, reportUnreachable);
  };

  const codeOnScreen = state?.flow?.deviceCode != null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The countdown and the time left read the clock, which only a timer moves.
  useEffect(() => {
    const timer = setInterval(
      () => {
        const atMs = Date.now();
        setNowMs(atMs);
        reimportEnding(atMs);
      },
      codeOnScreen ? CODE_TICK_MS : SLOW_TICK_MS,
    );
    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `reimportEnding` reads only refs and calls state setters; a new timer on every render would never fire.
  }, [codeOnScreen]);

  /** Sends one action and keeps the answer. Resolves to the answer, or null when nothing was sent. */
  const send = async (action: DesktopAwsAction): Promise<DesktopAwsState | null> => {
    const bridge = window.desktopBridge;
    if (sending.current || !bridge?.controlAws) return null;
    sending.current = true;
    const initial = revision.current;
    let value: DesktopAwsState;
    try {
      value = await bridge.controlAws(action);
    } catch {
      sending.current = false;
      reportUnreachable();
      return null;
    }
    sending.current = false;
    if (revision.current === initial) accept(value);
    const title = value.problem === null ? undefined : problemTitles[value.problem];
    if (title !== undefined) toastManager.add({ type: "error", title });
    return value;
  };

  const verificationUri = (sessionId: string): string | null =>
    state?.flow?.sessionId === sessionId ? (state.flow.deviceCode?.verificationUri ?? null) : null;

  const actions: AwsSectionActions = {
    onImportFromConfig: () => void send({ action: "import" }),
    onSignIn: (sessionId) => void send({ action: "sign-in", sessionId }),
    onCancelSignIn: (sessionId) => void send({ action: "cancel", sessionId }),
    onOpenBrowser: (sessionId) => {
      const uri = verificationUri(sessionId);
      if (uri === null || !URL.canParse(uri) || new URL(uri).protocol !== "https:") return;
      void window.desktopBridge?.openExternal(uri);
    },
    onCopyCode: (code) => copyToClipboard(code, undefined),
  };

  const view =
    state === null
      ? null
      : mapAwsState(state, {
          nowMs,
          formatTime: (iso) => formatUpcomingTimestamp(iso, timestampFormat, nowMs),
        });
  return { state, view, actions, nowMs, signedInAtMs };
}
