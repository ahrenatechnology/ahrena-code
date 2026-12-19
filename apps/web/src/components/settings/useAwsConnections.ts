import type { DesktopAwsAction, DesktopAwsProblem, DesktopAwsState } from "@t3tools/contracts";
import { msg, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatShortTimestamp } from "../../timestampFormat";
import { toastManager } from "../ui/toast";
import { mapAwsState, type AwsViewContext } from "./AwsConnections.logic";
import { sessionNameFromStartUrl } from "./AwsSettingsSection.logic";
import type { AwsSectionActions, AwsSectionView } from "./connectionsView";

const SLOW_TICK_MS = 30_000;
const CODE_TICK_MS = 1_000;

type Changing = AwsViewContext["changing"];

const isSignedIn = (state: DesktopAwsState, sessionId: string): boolean =>
  state.sessions.some(
    (entry) =>
      entry.id === sessionId &&
      (entry.status === "valid" || entry.status === "storage-unavailable"),
  );

/** When each session's device code first appeared; a session without a code on screen has none. */
function trackCodes(
  previous: ReadonlyMap<string, number>,
  state: DesktopAwsState,
  nowMs: number,
): ReadonlyMap<string, number> {
  const code = state.flow?.deviceCode;
  if (state.flow === null || code === null || code === undefined) {
    return previous.size === 0 ? previous : new Map();
  }
  if (previous.has(state.flow.sessionId)) return previous;
  return new Map([[state.flow.sessionId, nowMs]]);
}

/**
 * The state layer of the AWS section: the desktop's published state mapped into the view the
 * section draws, and the section's actions sent to the desktop as `DesktopAwsAction`s.
 * `view` is `null` until the desktop has answered once, and while its AWS module is disabled.
 */
export function useAwsConnections(): {
  readonly view: AwsSectionView | null;
  readonly actions: AwsSectionActions;
} {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [state, setState] = useState<DesktopAwsState | null>(null);
  const [changing, setChanging] = useState<Changing>(null);
  const [codeShownAt, setCodeShownAt] = useState<ReadonlyMap<string, number>>(new Map());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const revision = useRef(0);
  const sending = useRef(false);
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
    const now = Date.now();
    setState(value);
    setNowMs(now);
    setCodeShownAt((previous) => trackCodes(previous, value, now));
    setChanging((previous) =>
      previous !== null && !isSignedIn(value, previous.sessionId) ? null : previous,
    );
  };
  const reportUnreachable = () => {
    toastManager.add({ type: "error", title: gt`Could not reach the desktop app.` });
  };
  const problemTitles: Partial<Record<DesktopAwsProblem, string>> = {
    busy: gt`Another AWS action is in progress.`,
    "unknown-selection": gt`That account or role is no longer available. Sign in again.`,
    "unknown-session": gt`That session no longer exists.`,
    "session-exists": gt`A session with that name already exists.`,
    "too-many-sessions": gt`You can keep up to 32 sessions.`,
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

  const codeOnScreen = state?.flow?.deviceCode != null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The countdown and the time left read the clock, which only a timer moves.
  useEffect(() => {
    const timer = setInterval(
      () => setNowMs(Date.now()),
      codeOnScreen ? CODE_TICK_MS : SLOW_TICK_MS,
    );
    return () => clearInterval(timer);
  }, [codeOnScreen]);

  /** Sends one action and keeps the answer. Resolves to the answer, or null when nothing was sent. */
  const send = async (action: DesktopAwsAction): Promise<DesktopAwsState | null> => {
    const bridge = window.desktopBridge;
    if (sending.current || !bridge?.controlAws) return null;
    sending.current = true;
    const initial = revision.current;
    try {
      const value = await bridge.controlAws(action);
      if (revision.current === initial) accept(value);
      const title = value.problem === null ? undefined : problemTitles[value.problem];
      if (title !== undefined) toastManager.add({ type: "error", title });
      return value;
    } catch {
      reportUnreachable();
      return null;
    } finally {
      sending.current = false;
    }
  };

  const verificationUri = (sessionId: string): string | null =>
    state?.flow?.sessionId === sessionId ? (state.flow.deviceCode?.verificationUri ?? null) : null;

  const actions: AwsSectionActions = {
    onAddSession: ({ startUrl, region }) => {
      const sessionId = sessionNameFromStartUrl(startUrl);
      if (sessionId === null) return;
      void send({ action: "add-session", sessionId, startUrl, region }).then((added) => {
        if (added === null || added.problem !== null) return;
        void send({ action: "sign-in", sessionId });
      });
    },
    onImportFromConfig: () => void send({ action: "import" }),
    onSignIn: (sessionId) => void send({ action: "sign-in", sessionId }),
    onCancelSignIn: (sessionId) => {
      if (changing?.sessionId === sessionId) {
        setChanging(null);
        return;
      }
      void send({ action: "cancel", sessionId });
    },
    onOpenBrowser: (sessionId) => {
      const uri = verificationUri(sessionId);
      if (uri === null || !URL.canParse(uri) || new URL(uri).protocol !== "https:") return;
      void window.desktopBridge?.openExternal(uri);
    },
    onCopyCode: (code) => copyToClipboard(code, undefined),
    onSelectAccount: (sessionId, accountId) => {
      if (changing?.sessionId === sessionId) {
        setChanging({ sessionId, accountId });
        return;
      }
      void send({ action: "select-account", sessionId, accountId });
    },
    onChooseAccountAndRole: ({ sessionName, accountId, role }) => {
      setChanging(null);
      void send({ action: "select-role", sessionId: sessionName, accountId, roleName: role });
    },
    onChangeAccountOrRole: (sessionId) => setChanging({ sessionId, accountId: null }),
    onSignOut: (sessionId) => void send({ action: "sign-out", sessionId }),
    onRemoveSession: (sessionId) => void send({ action: "remove-session", sessionId }),
  };

  const view =
    state === null
      ? null
      : mapAwsState(state, {
          nowMs,
          formatTime: (iso) => formatShortTimestamp(iso, timestampFormat),
          deviceCodeShownAtMs: codeShownAt,
          changing,
        });
  return { view, actions };
}
