import type {
  DesktopVpnAction,
  DesktopVpnProblem,
  DesktopVpnState,
  EnvironmentId,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { persistClientSettingsUpdate, useClientSettings } from "../../hooks/useSettings";
import { formatShortTimestamp, parseTimestampDate } from "../../timestampFormat";
import { toastManager } from "../ui/toast";
import type { VpnAnswer, VpnSectionActions, VpnSectionView } from "./connectionsView";
import { mapVpnState, refillableUsernames, UNREADABLE_VPN_VIEW } from "./VpnConnections.logic";

const MINUTE_MS = 60_000;

const DATE_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: "short" });

const formatDate = (iso: string): string => {
  const date = parseTimestampDate(iso);
  return date === null ? iso : DATE_FORMAT.format(date);
};

/** Two sends of the same action on the same profile are one; different actions never wait for each other. */
const keyOf = (action: DesktopVpnAction): string =>
  `${action.action}:${"profileId" in action ? action.profileId : ""}`;

/**
 * The state layer of the VPN section: the desktop's published state mapped into the view the
 * section draws, and the section's actions sent to the desktop as `DesktopVpnAction`s.
 * `view` is `null` until the desktop has answered once, and while its VPN module is disabled;
 * when the first read fails it is the unreadable view, until a push or a good read replaces it.
 */
export function useVpnConnections(
  environments: readonly { readonly environmentId: EnvironmentId; readonly label: string }[],
): {
  readonly view: VpnSectionView | null;
  readonly actions: VpnSectionActions;
} {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const bindings = useClientSettings((settings) => settings.localVpnEnvironmentBindings);
  const [state, setState] = useState<DesktopVpnState | null>(null);
  const [pending, setPending] = useState<readonly string[]>([]);
  const [readFailed, setReadFailed] = useState(false);
  const [usernames, setUsernames] = useState<Readonly<Record<string, string>>>({});
  const [attemptedAt, setAttemptedAt] = useState<Readonly<Record<string, string>>>({});
  const [nowMs, setNowMs] = useState(() => Date.now());
  const revision = useRef(0);
  const inFlight = useRef(new Set<string>());
  const focusCheck = useRef(false);
  const readFailing = useRef(false);

  const accept = (value: DesktopVpnState) => {
    readFailing.current = false;
    setReadFailed(false);
    setState(value);
    setUsernames((current) => refillableUsernames(current, value));
    setNowMs(Date.now());
  };
  const reportUnreachable = () => {
    toastManager.add({ type: "error", title: gt`Could not access the local VPN. Try again.` });
  };
  // One toast per failure: a read that fails again while the row is already shown adds none.
  const reportReadFailed = () => {
    if (!readFailing.current) reportUnreachable();
    readFailing.current = true;
    setReadFailed(true);
  };
  const reportSaveFailed = () => {
    toastManager.add({ type: "error", title: gt`Could not save the VPN link. Try again.` });
  };
  /** Reads the desktop's state; a push that arrives meanwhile wins over the answer. */
  const read = (live: () => boolean) => {
    const initial = revision.current;
    void window.desktopBridge?.getVpnState?.().then(
      (value) => {
        if (live() && revision.current === initial) accept(value);
      },
      () => {
        if (live()) reportReadFailed();
      },
    );
  };
  const problemTitles: Record<DesktopVpnProblem, string> = {
    busy: gt`Another VPN action is pending. Disconnect it before connecting again.`,
    "unknown-profile": gt`This VPN profile is no longer available.`,
    "other-vpn-active": gt`Disconnect the other VPN first.`,
    "not-connected": gt`This VPN is not connected.`,
    "helper-not-approved": gt`Approve the VPN helper in macOS first.`,
    "storage-unavailable": gt`Could not read or save the VPN profiles on this computer.`,
    "invalid-answer": gt`The sign-in answer was not accepted.`,
  };
  const helperMissingTitle = gt`The VPN helper is not installed in this build.`;
  const outsideApplicationsTitle = gt`Open Ahrena Code from Applications to use the VPN.`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native VPN actions also originate in the tray; subscribe while this panel is mounted and ignore a cached read overtaken by an event.
  useEffect(() => {
    let disposed = false;
    const unsubscribe = window.desktopBridge?.onVpnState?.((value) => {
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The time since connecting reads the clock, which only a timer moves.
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), MINUTE_MS);
    return () => clearInterval(timer);
  }, []);

  const helperPending = state?.helper === "approval-pending";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The person approves the helper in System Settings, outside this window; focus coming back is the only signal.
  useEffect(() => {
    if (!helperPending) return;
    const check = () => {
      const bridge = window.desktopBridge;
      if (focusCheck.current || !bridge?.controlVpn) return;
      focusCheck.current = true;
      const initial = revision.current;
      // Outside `send`: it shares no key with a click and shows nothing, so it can never take a click's place.
      void bridge.controlVpn({ action: "check-helper" }).then(
        (value) => {
          focusCheck.current = false;
          if (revision.current === initial) accept(value);
        },
        () => {
          focusCheck.current = false;
        },
      );
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `accept` only calls a state setter.
  }, [helperPending]);

  /** Sends one action and keeps the answer. Resolves to the answer, or null when nothing was sent. */
  const send = async (action: DesktopVpnAction): Promise<DesktopVpnState | null> => {
    const bridge = window.desktopBridge;
    const key = keyOf(action);
    if (inFlight.current.has(key) || !bridge?.controlVpn) return null;
    inFlight.current.add(key);
    setPending([...inFlight.current]);
    const initial = revision.current;
    let value: DesktopVpnState | null = null;
    try {
      value = await bridge.controlVpn(action);
    } catch {
      reportUnreachable();
    }
    inFlight.current.delete(key);
    setPending([...inFlight.current]);
    if (value === null) return null;
    if (revision.current === initial) accept(value);
    if (value.problem !== null) {
      const title =
        value.problem !== "helper-not-approved"
          ? problemTitles[value.problem]
          : value.helper === "not-installed"
            ? helperMissingTitle
            : value.helper === "outside-applications"
              ? outsideApplicationsTitle
              : problemTitles[value.problem];
      toastManager.add({ type: "error", title });
    }
    return value;
  };

  /** Writes the links from the settings as they are when the save runs, never from a list captured earlier. */
  const saveBindings = (change: (current: typeof bindings) => typeof bindings) => {
    void persistClientSettingsUpdate((current) => ({
      ...current,
      localVpnEnvironmentBindings: [...change(current.localVpnEnvironmentBindings)],
    })).catch(reportSaveFailed);
  };
  const forgetUsername = (profileId: string) => {
    setUsernames((current) =>
      Object.fromEntries(Object.entries(current).filter(([id]) => id !== profileId)),
    );
  };

  const actions: VpnSectionActions = {
    onImportProfile: () => void send({ action: "import" }),
    onConnect: (profileId) => {
      setAttemptedAt((current) => ({ ...current, [profileId]: new Date().toISOString() }));
      void send({ action: "connect", profileId });
    },
    onAnswer: (profileId, answer: VpnAnswer) => {
      const { username } = answer;
      if (username !== undefined)
        setUsernames((current) => ({ ...current, [profileId]: username }));
      void send({ action: "answer", profileId, ...answer, remember: false });
    },
    onCancel: (profileId) => {
      forgetUsername(profileId);
      void send({ action: "disconnect", profileId });
    },
    onDisconnect: (profileId) => {
      forgetUsername(profileId);
      void send({ action: "disconnect", profileId });
    },
    onRemoveProfile: (profileId) => {
      const removed = state?.profiles.find((profile) => profile.id === profileId);
      void send({ action: "remove", profileId }).then((value) => {
        if (removed === undefined || value === null) return;
        // Only a ready answer that lists profiles says the profile is gone: a disabled module or
        // unreadable storage answers with none.
        if (value.status !== "ready" || value.problem !== null) return;
        if (value.profiles.some((profile) => profile.id === profileId)) return;
        saveBindings((current) =>
          current.filter((binding) => binding.profileName !== removed.name),
        );
      });
    },
    onOpenSystemSettings: () => void send({ action: "open-helper-settings" }),
    onCheckHelperAgain: () => void send({ action: "check-helper" }),
    onLinkEnvironment: (environmentId, profileName) => {
      saveBindings((current) => [
        ...current.filter((binding) => binding.environmentId !== environmentId),
        ...(profileName === null
          ? []
          : [{ environmentId: environmentId as EnvironmentId, profileName }]),
      ]);
    },
    onReadAgain: () => read(() => true),
  };

  const mapped = mapVpnState(state, {
    nowMs,
    formatTime: (iso) => formatShortTimestamp(iso, timestampFormat),
    formatDate,
    environments,
    bindings,
    importing: pending.includes(keyOf({ action: "import" })),
    answering: pending
      .filter((key) => key.startsWith("answer:"))
      .map((key) => key.slice("answer:".length)),
    usernames,
    connecting: pending
      .filter((key) => key.startsWith("connect:"))
      .map((key) => key.slice("connect:".length)),
    attemptedAt,
  });
  const view = state === null && readFailed ? UNREADABLE_VPN_VIEW : mapped;
  return { view, actions };
}
