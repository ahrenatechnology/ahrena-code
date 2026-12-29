import type {
  DesktopAwsState,
  EnvironmentId,
  MachineAwsMachine,
  MachineAwsRow,
  MachineAwsSignInAllStarted,
} from "@t3tools/contracts";
import { acceptVerificationUri } from "@t3tools/shared/machineAws";
import { useEffect, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import type { AwsSectionActions } from "./connectionsView";
import type { MachineAwsEnvironmentsSource } from "./machineAwsEnvironments";
import type {
  MachineAwsEntry,
  MachineAwsSessionsActions,
  MachineAwsSessionsView,
  MachineAwsSignInOutcome,
} from "./MachineAwsSessions";
import {
  buildMachineAwsView,
  machineAwsKey,
  type MachineAwsEnvironment,
  type MachineAwsRead,
  type MachineAwsRun,
} from "./MachineAwsSessions.logic";

const SLOW_TICK_MS = 30_000;
const CODE_TICK_MS = 1_000;
/** After this many dropped waits in a row, the row stays failed until the person acts. */
const MAX_DROPS = 3;
const REREAD_BASE_MS = 1_000;

type SessionEntry = Extract<MachineAwsEntry, { readonly kind: "session" }>;

/**
 * The state layer of the every-machine AWS table. The Mac's rows and its sign-in come from the
 * desktop through `aws`; each environment's rows and its sign-in come from `machines`, so a row's
 * sign-in always starts on that row's machine and never on the Mac for an environment's row.
 */
export function useMachineAwsSessions(input: {
  readonly aws: {
    readonly state: DesktopAwsState | null;
    readonly actions: AwsSectionActions;
    /** The clock and the finished sign-ins the SSM cards read the Mac's sessions by. */
    readonly nowMs?: number;
    readonly signedInAtMs?: ReadonlyMap<string, number>;
  };
  readonly machines: MachineAwsEnvironmentsSource;
  /** When this Mac's tunnels last failed on an expired login, by session id. */
  readonly loginFailures?: ReadonlyMap<string, number>;
}): { readonly view: MachineAwsSessionsView; readonly actions: MachineAwsSessionsActions } {
  const { aws, machines } = input;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [runs, setRuns] = useState<ReadonlyMap<string, MachineAwsRun>>(new Map());
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, MachineAwsSignInOutcome>>(new Map());
  const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set());
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [retrying, setRetrying] = useState<ReadonlySet<EnvironmentId>>(new Set());
  const [lastAttempts, setLastAttempts] = useState<ReadonlyMap<EnvironmentId, number>>(new Map());
  /** When each environment's retry was pressed, until a new read of it settles the attempt. */
  const attempts = useRef(new Map<EnvironmentId, number>());
  /** The sign-in each row is waiting on now; an answer for an older one is ignored. */
  const current = useRef(new Map<string, number>());
  const counter = useRef(0);
  /**
   * The rows whose running sign-in is followed, each with its environment. A row leaves when a read
   * of that environment shows it not running, when its wait is canceled or refused, or when it is read
   * again after a dropped wait.
   */
  const watched = useRef(new Map<string, EnvironmentId>());
  /** The last read seen of each environment; only a new one can open or close a row's wait. */
  const seen = useRef(new Map<EnvironmentId, MachineAwsRead>());
  /** The held wait of each row, one at a time; aborting it releases the request on the machine. */
  const waits = useRef(new Map<string, AbortController>());
  /** How many waits of each row dropped in a row. */
  const drops = useRef(new Map<string, number>());
  /** The delayed re-read each dropped row is due. */
  const rereads = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const codeOnScreen =
    aws.state?.flow?.deviceCode != null ||
    [...runs.values()].some((run) => run.login?.deviceCode != null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The countdown reads the clock, which only a timer moves.
  useEffect(() => {
    const timer = setInterval(
      () => setNowMs(Date.now()),
      codeOnScreen ? CODE_TICK_MS : SLOW_TICK_MS,
    );
    return () => clearInterval(timer);
  }, [codeOnScreen]);

  const setRun = (key: string, run: MachineAwsRun | null) =>
    setRuns((previous) => {
      const next = new Map(previous);
      if (run === null) next.delete(key);
      else next.set(key, run);
      return next;
    });
  const setDroppedRow = (key: string, isDropped: boolean) =>
    setDropped((previous) => {
      const next = new Set(previous);
      if (isDropped) next.add(key);
      else next.delete(key);
      return next;
    });
  const setOutcome = (key: string, outcome: MachineAwsSignInOutcome | null) =>
    setOutcomes((previous) => {
      const next = new Map(previous);
      if (outcome === null) next.delete(key);
      else next.set(key, outcome);
      return next;
    });
  /** Ends the row's sign-in; false when a newer one replaced it, which then owns the row. */
  const end = (key: string, id: number, outcome: MachineAwsSignInOutcome | null): boolean => {
    if (current.current.get(key) !== id) return false;
    current.current.delete(key);
    setRun(key, null);
    setOutcome(key, outcome);
    return true;
  };

  /** Releases the row's open wait, if any: the request on the machine is interrupted. */
  const closeWait = (key: string) => {
    waits.current.get(key)?.abort();
    waits.current.delete(key);
  };

  /** Stops following the row and reads its machine again, whose answer says whether it still runs. */
  const readAgain = (environmentId: EnvironmentId, key: string) => {
    // A newer sign-in may own the row by now; it stays followed.
    if (!current.current.has(key)) watched.current.delete(key);
    machines.refresh(environmentId);
  };

  const cancelReread = (key: string) => {
    clearTimeout(rereads.current.get(key));
    rereads.current.delete(key);
  };

  /** Draws the row failed and reads its machine again later, backing off, up to `MAX_DROPS`. */
  const onDrop = (environmentId: EnvironmentId, key: string) => {
    const before = drops.current.get(key) ?? 0;
    drops.current.set(key, before + 1);
    setDroppedRow(key, true);
    cancelReread(key);
    if (before + 1 >= MAX_DROPS) {
      watched.current.delete(key);
      return;
    }
    // The row stays followed until then, so no other read reopens its wait early.
    rereads.current.set(
      key,
      setTimeout(
        () => {
          rereads.current.delete(key);
          readAgain(environmentId, key);
        },
        REREAD_BASE_MS * 2 ** before,
      ),
    );
  };

  /** Waits for the row's sign-in to end, then reads the machine again; `id` is the run that owns it. */
  const awaitEnd = async (environmentId: EnvironmentId, name: string, key: string, id: number) => {
    closeWait(key);
    const wait = new AbortController();
    waits.current.set(key, wait);
    const settle = () => {
      if (waits.current.get(key) === wait) waits.current.delete(key);
    };
    let finished;
    try {
      finished = await machines.waitForSignIn(environmentId, name, wait.signal);
    } catch {
      // Our own abort is a release, not a failure: whoever aborted already owns the row.
      if (wait.signal.aborted) return;
      settle();
      // A dropped wait says nothing of how the sign-in ended: draw it failed, and read the machine
      // again, which shows whether it still runs and so whether the next read opens one new wait.
      if (end(key, id, "failed")) onDrop(environmentId, key);
      return;
    }
    if (wait.signal.aborted) return;
    settle();
    drops.current.delete(key);
    const outcome =
      finished.state === "failed" ? "failed" : finished.state === "timed-out" ? "timed-out" : null;
    if (end(key, id, outcome)) machines.refresh(environmentId);
  };

  /** Ends the environment's retry by the read that answered it: a failed one keeps its time. */
  const settleRetry = (environmentId: EnvironmentId, read: MachineAwsRead) => {
    const attemptedAtMs = attempts.current.get(environmentId);
    if (attemptedAtMs === undefined || read.status === "loading") return;
    attempts.current.delete(environmentId);
    setRetrying((previous) => new Set([...previous].filter((id) => id !== environmentId)));
    setLastAttempts((previous) => {
      const next = new Map(previous);
      if (read.status === "unreadable") next.set(environmentId, attemptedAtMs);
      else next.delete(environmentId);
      return next;
    });
  };

  const retryOnEnvironment = (environmentId: EnvironmentId) => {
    attempts.current.set(environmentId, Date.now());
    setRetrying((previous) => new Set([...previous, environmentId]));
    machines.refresh(environmentId);
  };

  /** `all` renews the session through sign-in to all, which may need no sign-in at all. */
  const signInOnEnvironment = async (row: MachineAwsRow, all = false): Promise<void> => {
    const { environmentId } = row.machine;
    if (environmentId === null) return;
    const key = machineAwsKey(row.machine, row.name);
    const id = ++counter.current;
    closeWait(key);
    cancelReread(key);
    drops.current.delete(key);
    setDroppedRow(key, false);
    current.current.set(key, id);
    watched.current.set(key, environmentId);
    setOutcome(key, null);
    setRun(key, { login: null });
    // A refusal or a failed call says nothing of why on screen: the machine's own text stays out.
    let answer: MachineAwsSignInAllStarted;
    try {
      answer = all
        ? await machines.signInAll(environmentId, row.name)
        : { status: "started", login: await machines.signIn(environmentId, row.name) };
    } catch {
      if (end(key, id, "refused")) readAgain(environmentId, key);
      return;
    }
    if (current.current.get(key) !== id) return;
    if (answer.status === "renewed") {
      if (end(key, id, null)) readAgain(environmentId, key);
      return;
    }
    setRun(key, { login: answer.login });
    await awaitEnd(environmentId, row.name, key, id);
  };

  /** Follows a sign-in the machine already runs: no start, the same wait and the same end. */
  const watchOnEnvironment = (environmentId: EnvironmentId, name: string, key: string): void => {
    const id = ++counter.current;
    current.current.set(key, id);
    watched.current.set(key, environmentId);
    setDroppedRow(key, false);
    setOutcome(key, null);
    setRun(key, { login: null });
    void awaitEnd(environmentId, name, key, id);
  };

  /** Stops following the rows `gone` picks, unless a sign-in of this page still owns them. */
  const unfollow = (gone: (key: string, owner: EnvironmentId) => boolean) => {
    for (const [key, owner] of watched.current) {
      if (gone(key, owner) && !current.current.has(key)) watched.current.delete(key);
    }
  };

  /** Waits on each sign-in this read shows running and not followed yet; returns their rows. */
  const followRunning = ({ environmentId, label, isLocal, read }: MachineAwsEnvironment) => {
    const running = new Set<string>();
    if (isLocal || read.status !== "ready") return running;
    const machine: MachineAwsMachine = {
      kind: "environment",
      environmentId,
      label: label.slice(0, 128),
    };
    for (const session of read.connector.sessions) {
      if (session.login.state !== "running") continue;
      const key = machineAwsKey(machine, session.name);
      running.add(key);
      if (watched.current.has(key) || current.current.has(key)) continue;
      if ((drops.current.get(key) ?? 0) >= MAX_DROPS) continue;
      watchOnEnvironment(environmentId, session.name, key);
    }
    return running;
  };

  // A sign-in the machine reports running that this page did not start is waited on once, from the
  // first read that shows it. Each environment is judged only when its own `read` object changes, so
  // neither a render nor another environment's read reopens a wait that dropped.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The wait is an external subscription to the machine's sign-in, opened by what a new `read` of that environment reports.
  useEffect(() => {
    const listed = new Set<EnvironmentId>();
    for (const environment of machines.environments) {
      const { environmentId, read } = environment;
      listed.add(environmentId);
      if (seen.current.get(environmentId) === read) continue;
      seen.current.set(environmentId, read);
      settleRetry(environmentId, read);
      const running = followRunning(environment);
      unfollow((key, owner) => owner === environmentId && !running.has(key));
    }
    // An environment no longer listed is forgotten, so it is judged afresh if it comes back.
    for (const environmentId of seen.current.keys()) {
      if (!listed.has(environmentId)) seen.current.delete(environmentId);
    }
    unfollow((_, owner) => !listed.has(owner));
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- followRunning and unfollow read refs and stable setters; the effect runs on the array and acts only on a `read` it has not seen.
  }, [machines.environments]);

  // Leaving the page releases every held wait, so none settles into a page that is gone.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The held waits are external requests; only unmounting releases them.
  useEffect(() => {
    const open = waits.current;
    const reads = seen.current;
    const due = rereads.current;
    return () => {
      for (const timer of due.values()) clearTimeout(timer);
      due.clear();
      for (const wait of open.values()) wait.abort();
      open.clear();
      current.current.clear();
      watched.current.clear();
      // A remount (Strict Mode) must judge the same reads again, or no wait would be reopened.
      reads.clear();
    };
  }, []);

  const cancelOnEnvironment = async (row: MachineAwsRow): Promise<void> => {
    const { environmentId } = row.machine;
    if (environmentId === null) return;
    const key = machineAwsKey(row.machine, row.name);
    current.current.delete(key);
    closeWait(key);
    setRun(key, null);
    try {
      await machines.cancelSignIn(environmentId, row.name);
    } catch {
      // The machine's sessions are read again below, and they say whether the sign-in still runs.
    }
    readAgain(environmentId, key);
  };

  /**
   * Renews the Mac's session on the server the desktop hosts. The Mac's sign-in is followed through
   * the desktop, so when the renewal needs a browser, the server's own sign-in is set aside for it.
   */
  const signInAllOnMac = async (entry: SessionEntry): Promise<void> => {
    const session = entry.row.name;
    const server = machines.macEnvironmentId ?? null;
    if (server !== null) {
      try {
        const answer = await machines.signInAll(server, session);
        if (answer.status === "renewed") {
          aws.actions.onImportFromConfig();
          return;
        }
        if (answer.status === "started") await machines.cancelSignIn(server, session);
      } catch {
        // The machine's own text stays out; the desktop's sign-in below is the way left.
      }
    }
    const needed =
      entry.state === "expired" || entry.state === "expiring" || entry.state === "none";
    if (needed && entry.row.signInAvailable) aws.actions.onSignIn(session);
  };

  const view = buildMachineAwsView({
    local: aws.state,
    environments: machines.environments,
    runs,
    outcomes,
    dropped,
    nowMs,
    sessionNowMs: aws.nowMs,
    signedInAtMs: aws.signedInAtMs,
    loginFailures: input.loginFailures,
    formatTime: (iso) => formatUpcomingTimestamp(iso, timestampFormat, nowMs),
    retrying,
    lastAttempts,
  });
  const actions: MachineAwsSessionsActions = {
    onRefresh: () => {
      setOutcomes(new Map());
      setDropped(new Set());
      drops.current.clear();
      // A row waiting for its delayed re-read is judged by the read asked for now.
      for (const key of rereads.current.keys()) {
        cancelReread(key);
        watched.current.delete(key);
      }
      aws.actions.onImportFromConfig();
      machines.refresh();
    },
    onSignIn: (row) =>
      row.machine.kind === "local" ? aws.actions.onSignIn(row.name) : void signInOnEnvironment(row),
    onCancelSignIn: (row) =>
      row.machine.kind === "local"
        ? aws.actions.onCancelSignIn(row.name)
        : void cancelOnEnvironment(row),
    onOpenBrowser: (row) => {
      if (row.machine.kind === "local") return aws.actions.onOpenBrowser(row.name);
      // The sign-in runs on the environment, but the person's browser is here.
      const uri =
        row.deviceCode === null ? null : acceptVerificationUri(row.deviceCode.verificationUri);
      if (uri !== null) void window.desktopBridge?.openExternal(uri);
    },
    onCopyCode: aws.actions.onCopyCode,
    onRetryMachine: (machine: MachineAwsMachine) =>
      machine.environmentId === null
        ? aws.actions.onImportFromConfig()
        : retryOnEnvironment(machine.environmentId),
    onSignInAll: (session) => {
      for (const entry of view.entries) {
        if (entry.kind !== "session" || entry.row.name !== session || entry.row.signingIn) continue;
        if (entry.row.machine.kind === "environment") void signInOnEnvironment(entry.row, true);
        else void signInAllOnMac(entry);
      }
    },
  };

  return { view, actions };
}
