import type { DesktopAwsState, MachineAwsMachine, MachineAwsRow } from "@t3tools/contracts";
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

  const signInOnEnvironment = async (row: MachineAwsRow): Promise<void> => {
    const { environmentId } = row.machine;
    if (environmentId === null) return;
    const key = machineAwsKey(row.machine, row.name);
    const id = ++counter.current;
    current.current.set(key, id);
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
    let finished;
    try {
      finished = await machines.waitForSignIn(environmentId, row.name);
    } catch {
      end(key, id, "failed");
      return;
    }
    const outcome =
      finished.state === "failed" ? "failed" : finished.state === "timed-out" ? "timed-out" : null;
    if (end(key, id, outcome)) machines.refresh(environmentId);
  };

  const cancelOnEnvironment = async (row: MachineAwsRow): Promise<void> => {
    const { environmentId } = row.machine;
    if (environmentId === null) return;
    const key = machineAwsKey(row.machine, row.name);
    current.current.delete(key);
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
