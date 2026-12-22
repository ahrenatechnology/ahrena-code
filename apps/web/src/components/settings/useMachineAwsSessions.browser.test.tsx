import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  type MachineAwsLogin,
  type MachineAwsRow,
} from "@t3tools/contracts";
import type { AwsConnectorView } from "@t3tools/shared/machineAws";
import { useEffect, useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import type { AwsSectionActions } from "./connectionsView";
import type { MachineAwsEnvironmentsSource } from "./machineAwsEnvironments";
import type { MachineAwsSessionsActions, MachineAwsSessionsView } from "./MachineAwsSessions";
import type { MachineAwsEnvironment } from "./MachineAwsSessions.logic";
import { useMachineAwsSessions } from "./useMachineAwsSessions";

const RENDER = EnvironmentId.make("render-scenarios");
const LAB = EnvironmentId.make("lab");

const idleLogin: MachineAwsLogin = {
  state: "idle",
  mode: null,
  startedAt: null,
  endedAt: null,
  timeoutSeconds: 300,
  exitCode: null,
  deviceCode: null,
};
const runningLogin: MachineAwsLogin = { ...idleLogin, state: "running", mode: "device-code" };

const connectorOf = (login: MachineAwsLogin): AwsConnectorView => ({
  state: "expired",
  cli: { found: true, version: 2, deviceCodeSupported: true },
  configFile: { status: "ok" },
  sessions: [
    {
      name: "acme",
      kind: "sso-session",
      startUrlHost: "example-portal.awsapps.com",
      region: "us-east-2",
      loginSupported: true,
      state: "expired",
      expiresAt: "2026-12-19T09:15:00.000Z",
      checkedAt: "2026-12-19T14:00:00.000Z",
      profiles: [],
      login,
    },
  ],
  outOfScope: [],
});

/** A new read on every call, as the seam reports a machine that was read again. */
const environmentOf = (
  environmentId: EnvironmentId,
  login: MachineAwsLogin = idleLogin,
): MachineAwsEnvironment => ({
  environmentId,
  label: environmentId,
  isLocal: false,
  read: { status: "ready", connector: connectorOf(login) },
});

/** A data seam the test drives: its reads change through `set`, its commands answer as the test says. */
function fakeMachines(initial: ReadonlyArray<MachineAwsEnvironment>) {
  let environments = initial;
  const listeners = new Set<() => void>();
  const source = {
    refresh: vi.fn<MachineAwsEnvironmentsSource["refresh"]>(),
    signIn: vi.fn<MachineAwsEnvironmentsSource["signIn"]>(async () => runningLogin),
    waitForSignIn: vi.fn<MachineAwsEnvironmentsSource["waitForSignIn"]>(
      () => Promise.withResolvers<MachineAwsLogin>().promise,
    ),
    cancelSignIn: vi.fn<MachineAwsEnvironmentsSource["cancelSignIn"]>(async () => undefined),
  };
  return {
    source,
    set: (next: ReadonlyArray<MachineAwsEnvironment>) => {
      environments = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    snapshot: () => environments,
  };
}
type FakeMachines = ReturnType<typeof fakeMachines>;

const macActions = () => ({
  onImportFromConfig: vi.fn<AwsSectionActions["onImportFromConfig"]>(),
  onSignIn: vi.fn<AwsSectionActions["onSignIn"]>(),
  onCancelSignIn: vi.fn<AwsSectionActions["onCancelSignIn"]>(),
  onOpenBrowser: vi.fn<AwsSectionActions["onOpenBrowser"]>(),
  onCopyCode: vi.fn<AwsSectionActions["onCopyCode"]>(),
});

/** What the hook returned on its latest render. */
interface Hooked {
  view: MachineAwsSessionsView | null;
  actions: MachineAwsSessionsActions | null;
}

function Probe({
  machines,
  mac,
  onResult,
}: {
  readonly machines: FakeMachines;
  readonly mac: AwsSectionActions;
  readonly onResult: (result: Hooked) => void;
}) {
  const environments = useSyncExternalStore(machines.subscribe, machines.snapshot);
  const { view, actions } = useMachineAwsSessions({
    aws: { state: null, actions: mac },
    machines: { ...machines.source, environments },
  });
  useEffect(() => {
    onResult({ view, actions });
  });
  return null;
}

const mount = async (machines: FakeMachines) => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const mac = macActions();
  const hooked: Hooked = { view: null, actions: null };
  const screen = await render(
    <Probe machines={machines} mac={mac} onResult={(result) => Object.assign(hooked, result)} />,
    { locale: "pt-BR" },
  );
  return { hooked, mac, screen, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
};

const actionsOf = (hooked: Hooked): MachineAwsSessionsActions => {
  if (hooked.actions === null) throw new Error("the hook did not render");
  return hooked.actions;
};

const sessionOf = (hooked: Hooked, environmentId: EnvironmentId) => {
  const entry = hooked.view?.entries.find(
    (candidate) =>
      candidate.kind === "session" && candidate.row.machine.environmentId === environmentId,
  );
  if (entry?.kind !== "session") throw new Error("the hook drew no session for the environment");
  return entry;
};

const rowOf = (hooked: Hooked, environmentId: EnvironmentId): MachineAwsRow =>
  sessionOf(hooked, environmentId).row;

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

/** A machine whose sign-in keeps running and whose every wait drops. */
const droppingMachines = () => {
  const machines = fakeMachines([environmentOf(RENDER, runningLogin)]);
  machines.source.waitForSignIn.mockRejectedValue(new Error("the connection dropped"));
  machines.source.refresh.mockImplementation(() =>
    machines.set([environmentOf(RENDER, runningLogin)]),
  );
  return machines;
};

describe("useMachineAwsSessions sign-in", () => {
  it("starts on the environment of the row, and on no other machine", async () => {
    const machines = fakeMachines([environmentOf(RENDER), environmentOf(LAB)]);
    await using mounted = await mount(machines);
    await act(async () => actionsOf(mounted.hooked).onSignIn(rowOf(mounted.hooked, LAB)));
    expect(machines.source.signIn).toHaveBeenCalledExactlyOnceWith(LAB, "acme");
    expect(mounted.mac.onSignIn).not.toHaveBeenCalled();
    expect(rowOf(mounted.hooked, LAB).signingIn).toBe(true);
    expect(rowOf(mounted.hooked, RENDER).signingIn).toBe(false);
  });
});

describe("useMachineAwsSessions dropped waits", () => {
  it("waits at most three times, reading again after 1 s and 2 s, and leaves the row failed", async () => {
    using _timers = fakeTimers();
    const machines = droppingMachines();
    await using mounted = await mount(machines);
    const { waitForSignIn, refresh } = machines.source;

    await pass(999);
    expect(refresh).not.toHaveBeenCalled();
    await pass(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(waitForSignIn).toHaveBeenCalledTimes(2);
    await pass(1_999);
    expect(refresh).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(waitForSignIn).toHaveBeenCalledTimes(3);
    await pass(60_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(waitForSignIn).toHaveBeenCalledTimes(3);
    expect(sessionOf(mounted.hooked, RENDER)).toMatchObject({
      outcome: "failed",
      row: { signingIn: false },
    });
  });

  it("counts from zero after a refresh, waiting again on a sign-in that still runs", async () => {
    using _timers = fakeTimers();
    const machines = droppingMachines();
    await using mounted = await mount(machines);
    const { waitForSignIn } = machines.source;
    await pass(60_000);
    expect(waitForSignIn).toHaveBeenCalledTimes(3);

    await act(async () => actionsOf(mounted.hooked).onRefresh());
    expect(waitForSignIn).toHaveBeenCalledTimes(4);
    await pass(1_000);
    expect(waitForSignIn).toHaveBeenCalledTimes(5);
  });
});

describe("useMachineAwsSessions unmount", () => {
  it("aborts the held wait and drops the pending re-read", async () => {
    using _timers = fakeTimers();
    const machines = fakeMachines([
      environmentOf(RENDER, runningLogin),
      environmentOf(LAB, runningLogin),
    ]);
    const signals: AbortSignal[] = [];
    machines.source.waitForSignIn.mockImplementation((environmentId, _session, signal) => {
      if (environmentId === RENDER) return Promise.reject(new Error("the connection dropped"));
      signals.push(signal);
      return Promise.withResolvers<MachineAwsLogin>().promise;
    });
    await using mounted = await mount(machines);
    await pass(0);
    expect(signals.map((signal) => signal.aborted)).toEqual([false]);

    await mounted.screen.unmount();
    expect(signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(machines.source.refresh).not.toHaveBeenCalled();
  });
});
