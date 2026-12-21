import type {
  DesktopAwsState,
  EnvironmentId,
  MachineAwsMachine,
  MachineAwsRow,
} from "@t3tools/contracts";
import { acceptVerificationUri } from "@t3tools/shared/machineAws";
import { useEffect, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { formatShortTimestamp } from "../../timestampFormat";
import type { AwsSectionActions } from "./connectionsView";
import type { MachineAwsEnvironmentsSource } from "./machineAwsEnvironments";
import type { MachineAwsSessionsActions, MachineAwsSessionsView } from "./MachineAwsSessions";
import type { MachineAwsSignInOutcome } from "./MachineAwsSessions";
import { buildMachineAwsView, machineAwsKey, type MachineAwsRun } from "./MachineAwsSessions.logic";

const SLOW_TICK_MS = 30_000;
const CODE_TICK_MS = 1_000;

/**
 * The state layer of the every-machine AWS table. The Mac's rows and its sign-in come from the
 * desktop through `aws`; each environment's rows and its sign-in come from `machines`, so a row's
 * sign-in always starts on that row's machine and never on the Mac for an environment's row.
 */
export function useMachineAwsSessions(input: {
  readonly aws: {
    readonly state: DesktopAwsState | null;
    readonly actions: AwsSectionActions;
  };
  readonly machines: MachineAwsEnvironmentsSource;
}): { readonly view: MachineAwsSessionsView; readonly actions: MachineAwsSessionsActions } {
  const { aws, machines } = input;
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [runs, setRuns] = useState<ReadonlyMap<string, MachineAwsRun>>(new Map());
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, MachineAwsSignInOutcome>>(new Map());
  const [nowMs, setNowMs] = useState(() => Date.now());
  /** The sign-in each row is waiting on now; an answer for an older one is ignored. */
  const current = useRef(new Map<string, number>());
  const counter = useRef(0);
  /** The rows whose running sign-in has a wait open, kept until a read shows them not running. */
  const watched = useRef(new Set<string>());
  /** The held wait of each row, one at a time; aborting it releases the request on the machine. */
  const waits = useRef(new Map<string, AbortController>());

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
      if (end(key, id, "failed")) {
        watched.current.delete(key);
        machines.refresh(environmentId);
      }
      return;
    }
    if (wait.signal.aborted) return;
    settle();
    const outcome =
      finished.state === "failed" ? "failed" : finished.state === "timed-out" ? "timed-out" : null;
    if (end(key, id, outcome)) machines.refresh(environmentId);
  };

  const signInOnEnvironment = async (row: MachineAwsRow): Promise<void> => {
    const { environmentId } = row.machine;
    if (environmentId === null) return;
    const key = machineAwsKey(row.machine, row.name);
    const id = ++counter.current;
    closeWait(key);
    current.current.set(key, id);
    watched.current.add(key);
    setOutcome(key, null);
    setRun(key, { login: null });
    // A refusal or a failed call says nothing of why on screen: the machine's own text stays out.
    let started;
    try {
      started = await machines.signIn(environmentId, row.name);
    } catch {
      end(key, id, "refused");
      return;
    }
    if (current.current.get(key) !== id) return;
    setRun(key, { login: started });
    await awaitEnd(environmentId, row.name, key, id);
  };

  /** Follows a sign-in the machine already runs: no start, the same wait and the same end. */
  const watchOnEnvironment = (environmentId: EnvironmentId, name: string, key: string): void => {
    const id = ++counter.current;
    current.current.set(key, id);
    watched.current.add(key);
    setOutcome(key, null);
    setRun(key, { login: null });
    void awaitEnd(environmentId, name, key, id);
  };

  // A sign-in the machine reports running that this page did not start is waited on once, from the
  // first read that shows it; a row is watched again only after a read showed it not running.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The wait is an external subscription to the machine's sign-in, opened by what the machine reports.
  useEffect(() => {
    const running = new Set<string>();
    for (const environment of machines.environments) {
      if (environment.isLocal || environment.read.status !== "ready") continue;
      const machine: MachineAwsMachine = {
        kind: "environment",
        environmentId: environment.environmentId,
        label: environment.label.slice(0, 128),
      };
      for (const session of environment.read.connector.sessions) {
        if (session.login.state !== "running") continue;
        const key = machineAwsKey(machine, session.name);
        running.add(key);
        if (watched.current.has(key) || current.current.has(key)) continue;
        watchOnEnvironment(environment.environmentId, session.name, key);
      }
    }
    for (const key of watched.current) {
      if (!running.has(key) && !current.current.has(key)) watched.current.delete(key);
    }
    // The read alone opens a wait: a wait that dropped reopens only from the next read, never from
    // the render its own end causes.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- watchOnEnvironment reads refs and stable setters; running it on every render would reopen a dropped wait from the stale read.
  }, [machines.environments]);

  // Leaving the page releases every held wait, so none settles into a page that is gone.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The held waits are external requests; only unmounting releases them.
  useEffect(() => {
    const open = waits.current;
    return () => {
      for (const wait of open.values()) wait.abort();
      open.clear();
      current.current.clear();
      watched.current.clear();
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
    machines.refresh(environmentId);
  };

  const actions: MachineAwsSessionsActions = {
    onRefresh: () => {
      setOutcomes(new Map());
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
        : machines.refresh(machine.environmentId),
  };

  const view = buildMachineAwsView({
    local: aws.state,
    environments: machines.environments,
    runs,
    outcomes,
    nowMs,
    formatTime: (iso) => formatShortTimestamp(iso, timestampFormat),
  });
  return { view, actions };
}
