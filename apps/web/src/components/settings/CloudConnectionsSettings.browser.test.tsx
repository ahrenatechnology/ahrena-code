import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  type DesktopAwsAction,
  type DesktopAwsFlow,
  type DesktopAwsSessionEntry,
  type DesktopAwsState,
  type DesktopBridge,
  type DesktopSsmAction,
  type DesktopSsmState,
  type MachineAwsLogin,
} from "@t3tools/contracts";
import type { AwsConnectorView } from "@t3tools/shared/machineAws";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { act, fakeTimers, render } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { CloudConnectionsSettings } from "./CloudConnectionsSettings";
import type { MachineAwsEnvironmentsSource } from "./machineAwsEnvironments";
import type { MachineAwsEnvironment } from "./MachineAwsSessions.logic";

/** Sets the device-local Labs flag through the settings store the section reads. */
const setCloudConnectionsEnabled = (cloudConnectionsEnabled: boolean) =>
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, cloudConnectionsEnabled });

/** Freezes the clock the countdown reads for one test; only `Date` is replaced. */
const setNow = (ms: number): Disposable => {
  vi.setSystemTime(ms);
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
};

/** The clock the device-code tests run on, and the expiry of a code AWS issued ten minutes earlier. */
const CODE_ISSUED_AT = Date.parse("2026-12-19T14:00:00.000Z");
const CODE_EXPIRES_AT = "2026-12-19T14:10:00.000Z";

const entry = (overrides: Partial<DesktopAwsSessionEntry> = {}): DesktopAwsSessionEntry => ({
  id: "acme",
  setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
  status: "signed-out",
  expiresAt: null,
  profiles: [],
  activeProfile: null,
  problem: null,
  ...overrides,
});

const flow = (overrides: Partial<DesktopAwsFlow> = {}): DesktopAwsFlow => ({
  sessionId: "acme",
  step: "working",
  deviceCode: null,
  ...overrides,
});

const awsState = (overrides: Partial<DesktopAwsState> = {}): DesktopAwsState => ({
  status: "idle",
  sessions: [],
  outOfScope: [],
  flow: null,
  problem: null,
  ...overrides,
});

const signedIn = entry({
  status: "valid",
  expiresAt: "2100-01-01T00:00:00.000Z",
  profiles: [{ name: "acme-producao", accountId: "123456789012", roleName: "Admin" }],
  activeProfile: { accountId: "123456789012", roleName: "Admin" },
});

function installDesktop(
  initial: DesktopAwsState,
  options: { reply?: (action: DesktopAwsAction) => DesktopAwsState; ssm?: DesktopSsmState } = {},
) {
  const previous = window.desktopBridge;
  setCloudConnectionsEnabled(true);
  let push: ((value: DesktopAwsState) => void) | undefined;
  const unsubscribe = vi.fn();
  const controlAws = vi.fn(async (action: DesktopAwsAction) => options.reply?.(action) ?? initial);
  const openExternal = vi.fn(async (_url: string) => true);
  const ssm = options.ssm ?? {
    status: "idle" as const,
    connections: [],
    problem: null,
    storeUnreadable: false,
  };
  const controlSsm = vi.fn(async (_action: DesktopSsmAction) => ssm);
  const bridge: Partial<DesktopBridge> = {
    getSsmState: async () => ssm,
    refreshSsmState: async () => ssm,
    controlSsm,
    onSsmState: () => () => {},
    getAwsState: async () => initial,
    refreshAwsState: async () => initial,
    controlAws,
    openExternal,
    onAwsState: (listener) => {
      push = listener;
      return unsubscribe;
    },
  };
  window.desktopBridge = bridge as DesktopBridge;
  return {
    controlAws,
    controlSsm,
    openExternal,
    unsubscribe,
    pushState: (value: DesktopAwsState) => act(async () => push?.(value)),
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      vi.restoreAllMocks();
    },
  };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });
const renderSection = () => render(<CloudConnectionsSettings />, { locale: "pt-BR" });

describe("CloudConnectionsSettings availability", () => {
  it("draws nothing when the Labs flag is off", async () => {
    using _desktop = installDesktop(awsState({ sessions: [entry()] }));
    setCloudConnectionsEnabled(false);
    await using screen = await renderSection();
    await expect.element(screen.getByText("acme", { exact: true })).not.toBeInTheDocument();
  });

  it("draws nothing while the desktop reports the AWS module disabled", async () => {
    using _desktop = installDesktop(awsState({ status: "disabled" }));
    await using screen = await renderSection();
    await expect.element(screen.getByText("AWS", { exact: true })).not.toBeInTheDocument();
  });

  it("stops listening to the desktop when the section goes away", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }));
    await using screen = await renderSection();
    await expect.element(screen.getByText("acme", { exact: true })).toBeVisible();
    await screen.unmount();
    expect(desktop.unsubscribe).toHaveBeenCalledOnce();
    await screen[Symbol.asyncDispose]();
  });
});

describe("CloudConnectionsSettings sign-in drives the desktop through its contract", () => {
  it("shows the device code from the desktop, opens only its https address and cancels on request", async () => {
    using _clock = setNow(CODE_ISSUED_AT);
    using desktop = installDesktop(awsState({ sessions: [entry()] }));
    await using screen = await renderSection();
    await desktop.pushState(
      awsState({
        status: "signing-in",
        sessions: [entry({ status: "signing-in" })],
        flow: flow({
          step: "device-code",
          deviceCode: {
            userCode: "ABCD-EFGH",
            verificationUri: "https://us-east-2.signin.aws/platform/authorize",
            expiresAt: CODE_EXPIRES_AT,
          },
        }),
      }),
    );
    await expect.element(screen.getByText("ABCD-EFGH", { exact: true })).toBeVisible();
    await expect.element(screen.getByText(/O código vale por mais 10:00\./)).toBeVisible();
    await userEvent.click(button("Abrir navegador"));
    expect(desktop.openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://us-east-2.signin.aws/platform/authorize",
    );
    await userEvent.click(button("Cancelar"));
    expect(desktop.controlAws).toHaveBeenLastCalledWith({ action: "cancel", sessionId: "acme" });
  });

  it("never shows a code whose address is not an AWS https link, so there is nothing to open", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }));
    await using screen = await renderSection();
    await desktop.pushState(
      awsState({
        status: "signing-in",
        sessions: [entry({ status: "signing-in" })],
        flow: flow({
          step: "device-code",
          deviceCode: {
            userCode: "ABCD-EFGH",
            verificationUri: "http://device.example/",
            expiresAt: CODE_EXPIRES_AT,
          },
        }),
      }),
    );
    await expect
      .element(screen.getByText("Aguardando o código de Este Mac.", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText("ABCD-EFGH", { exact: true })).not.toBeInTheDocument();
    await expect.element(button("Abrir navegador")).not.toBeInTheDocument();
  });

  it("reads the AWS config again on request", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn] }));
    await using _screen = await renderSection();
    await userEvent.click(button("Atualizar"));
    expect(desktop.controlAws).toHaveBeenLastCalledWith({ action: "import" });
  });
});

describe("CloudConnectionsSettings states from the desktop", () => {
  it("names a sign-in the desktop could not finish, without any detail of why", async () => {
    using _desktop = installDesktop(awsState({ sessions: [entry({ problem: "failed" })] }));
    await using screen = await renderSection();
    await expect.element(screen.getByText("O login não foi concluído")).toBeVisible();
    await expect.element(button("Entrar")).toBeVisible();
  });
});

describe("CloudConnectionsSettings when the desktop call fails", () => {
  const detail = "AccessDeniedException: arn:aws:iam::123456789012:role/Secret token=abc123";

  it("tells the person the desktop is unreachable and nothing of the failure's own text", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }), {
      reply: () => {
        throw new Error(detail);
      },
    });
    const toast = vi.spyOn(toastManager, "add");
    await using screen = await renderSection();
    await userEvent.click(button("Entrar"));
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(desktop.controlAws).toHaveBeenCalledOnce();
    expect(toast.mock.calls[0]?.[0]).toMatchObject({
      title: "Não foi possível acessar o aplicativo desktop.",
    });
    expect(JSON.stringify(toast.mock.calls)).not.toContain("AccessDenied");
    expect(JSON.stringify(toast.mock.calls)).not.toContain("abc123");
    expect(screen.container.textContent).not.toContain("abc123");
  });

  it("tells the person the desktop is unreachable when the first read fails", async () => {
    const previous = window.desktopBridge;
    const bridge: Partial<DesktopBridge> = {
      getAwsState: async () => {
        throw new Error(detail);
      },
      refreshAwsState: async () => awsState(),
      controlAws: async () => awsState(),
      onAwsState: () => () => {},
    };
    window.desktopBridge = bridge as DesktopBridge;
    setCloudConnectionsEnabled(true);
    using _restore = {
      [Symbol.dispose]: () => {
        if (previous) window.desktopBridge = previous;
        else delete window.desktopBridge;
        __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      },
    };
    const toast = vi.spyOn(toastManager, "add");
    await using screen = await renderSection();
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(JSON.stringify(toast.mock.calls)).not.toContain("abc123");
    expect(screen.container.textContent).not.toContain("abc123");
  });
});

describe("CloudConnectionsSettings sessions of every machine", () => {
  const RENDER = EnvironmentId.make("render-scenarios");
  const PORTAL_URI = "https://example-portal.awsapps.com/start/#/device?user_code=ABCD-EFGH";
  const SECRET = "AccessDeniedException: token=abc123 arn:aws:iam::123456789012:role/Secret";
  const idleLogin: MachineAwsLogin = {
    state: "idle",
    mode: null,
    startedAt: null,
    endedAt: null,
    timeoutSeconds: 300,
    exitCode: null,
    deviceCode: null,
  };
  const runningLogin = (withCode: boolean): MachineAwsLogin => ({
    ...idleLogin,
    state: "running",
    mode: "device-code",
    deviceCode: withCode
      ? {
          verificationUri: PORTAL_URI,
          userCode: "ABCD-EFGH",
          expiresAt: "2100-01-01T00:10:00.000Z",
        }
      : null,
  });
  const endedLogin = (state: MachineAwsLogin["state"]): MachineAwsLogin => ({
    ...idleLogin,
    state,
  });

  const connectorOf = (state: "expired" | "valid"): AwsConnectorView => ({
    state,
    cli: { found: true, version: 2, deviceCodeSupported: true },
    configFile: { status: "ok" },
    sessions: [
      {
        name: "acme",
        kind: "sso-session",
        startUrlHost: "example-portal.awsapps.com",
        region: "us-east-2",
        loginSupported: true,
        state,
        expiresAt: state === "valid" ? "2100-01-01T21:44:00.000Z" : "2026-12-19T09:15:00.000Z",
        checkedAt: "2026-12-19T14:00:00.000Z",
        profiles: [],
        login: idleLogin,
      },
    ],
    outOfScope: [],
  });
  const environmentOf = (read: MachineAwsEnvironment["read"]): MachineAwsEnvironment => ({
    environmentId: RENDER,
    label: "Render scenarios",
    isLocal: false,
    read,
  });
  const expiredEnvironment = environmentOf({ status: "ready", connector: connectorOf("expired") });
  const validEnvironment = environmentOf({ status: "ready", connector: connectorOf("valid") });

  /** A data seam the test drives: its reads change through `set`, its commands answer as the test says. */
  function fakeMachines(initial: ReadonlyArray<MachineAwsEnvironment>) {
    let environments = initial;
    const listeners = new Set<() => void>();
    const source = {
      refresh: vi.fn<MachineAwsEnvironmentsSource["refresh"]>(),
      signIn: vi.fn<MachineAwsEnvironmentsSource["signIn"]>(),
      waitForSignIn: vi.fn<MachineAwsEnvironmentsSource["waitForSignIn"]>(),
      cancelSignIn: vi.fn<MachineAwsEnvironmentsSource["cancelSignIn"]>(async () => undefined),
      signInAll: vi.fn<MachineAwsEnvironmentsSource["signInAll"]>(),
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

  function WithMachines({ machines }: { readonly machines: FakeMachines }) {
    const environments = useSyncExternalStore(machines.subscribe, machines.snapshot);
    return <CloudConnectionsSettings machineAws={{ ...machines.source, environments }} />;
  }
  const renderWith = (machines: FakeMachines) =>
    render(<WithMachines machines={machines} />, { locale: "pt-BR" });
  const environmentRow = () => page.getByRole("row", { name: /^Render scenarios/ });

  it("signs in on the environment, never on the Mac, and shows its code and link until the sign-in ends", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn] }));
    const machines = fakeMachines([expiredEnvironment]);
    const started = Promise.withResolvers<MachineAwsLogin>();
    const ended = Promise.withResolvers<MachineAwsLogin>();
    machines.source.signIn.mockReturnValue(started.promise);
    machines.source.waitForSignIn.mockReturnValue(ended.promise);
    machines.source.refresh.mockImplementation(() => machines.set([validEnvironment]));
    await using screen = await renderWith(machines);

    await userEvent.click(
      environmentRow().getByRole("button", { name: "Entrar de novo", exact: true }),
    );
    expect(machines.source.signIn).toHaveBeenCalledExactlyOnceWith(RENDER, "acme");
    expect(desktop.controlAws).not.toHaveBeenCalled();
    await expect
      .element(screen.getByText("Aguardando o código de Render scenarios.", { exact: true }))
      .toBeVisible();

    await act(async () => started.resolve(runningLogin(true)));
    await expect
      .element(screen.getByText("O login está sendo feito em Render scenarios, não neste Mac."))
      .toBeVisible();
    await expect.element(screen.getByText("ABCD-EFGH", { exact: true })).toBeVisible();
    await expect.element(screen.getByText(PORTAL_URI, { exact: true })).toBeVisible();
    await userEvent.click(button("Abrir navegador"));
    expect(desktop.openExternal).toHaveBeenCalledExactlyOnceWith(PORTAL_URI);

    await act(async () => ended.resolve(endedLogin("succeeded")));
    expect(machines.source.refresh).toHaveBeenCalledWith(RENDER);
    await expect.element(environmentRow()).toMatchTextContent("Válida");
    await expect.element(screen.getByText("ABCD-EFGH", { exact: true })).not.toBeInTheDocument();
  });

  it.each([
    { how: "is refused", title: "Não foi possível começar o login em Render scenarios" },
    { how: "fails", title: "O login não foi concluído", ends: "failed" as const },
    { how: "times out", title: "O código expirou", ends: "timed-out" as const },
  ])(
    "keeps the row and says so, without the machine's own text, when the sign-in $how",
    async (outcome) => {
      using _desktop = installDesktop(awsState({ sessions: [signedIn] }));
      const machines = fakeMachines([expiredEnvironment]);
      if (outcome.ends === undefined) {
        machines.source.signIn.mockRejectedValue(new Error(SECRET));
      } else {
        machines.source.signIn.mockResolvedValue(runningLogin(false));
        machines.source.waitForSignIn.mockResolvedValue(endedLogin(outcome.ends));
      }
      await using screen = await renderWith(machines);

      await userEvent.click(
        environmentRow().getByRole("button", { name: "Entrar de novo", exact: true }),
      );

      await expect.element(screen.getByText(outcome.title, { exact: true })).toBeVisible();
      await expect
        .element(environmentRow().getByRole("button", { name: "Entrar de novo", exact: true }))
        .toBeVisible();
      expect(screen.container.textContent).not.toContain("abc123");
      expect(screen.container.textContent).not.toContain("AccessDenied");
    },
  );

  it.each([
    { ends: "succeeded" as const, shows: "Válida" },
    { ends: "failed" as const, shows: "O login não foi concluído" },
  ])(
    "waits on a sign-in already running when the page opens, and its end ($ends) is drawn",
    async ({ ends, shows }) => {
      using _desktop = installDesktop(awsState({ sessions: [signedIn] }));
      const idle = connectorOf("expired");
      const alreadyRunning = environmentOf({
        status: "ready",
        connector: {
          ...idle,
          sessions: idle.sessions.map((session) => ({
            ...session,
            login: { ...idleLogin, state: "running", mode: "device-code" },
          })),
        },
      });
      const machines = fakeMachines([alreadyRunning]);
      const ended = Promise.withResolvers<MachineAwsLogin>();
      machines.source.waitForSignIn.mockReturnValue(ended.promise);
      machines.source.refresh.mockImplementation(() => machines.set([validEnvironment]));
      await using screen = await renderWith(machines);

      await vi.waitFor(() =>
        expect(machines.source.waitForSignIn).toHaveBeenCalledExactlyOnceWith(
          RENDER,
          "acme",
          expect.any(AbortSignal),
        ),
      );
      expect(machines.source.signIn).not.toHaveBeenCalled();

      await act(async () => ended.resolve(endedLogin(ends)));
      if (ends === "succeeded") {
        expect(machines.source.refresh).toHaveBeenCalledWith(RENDER);
        await expect.element(environmentRow()).toMatchTextContent(shows);
      } else {
        await expect.element(screen.getByText(shows, { exact: true })).toBeVisible();
      }
      expect(machines.source.waitForSignIn).toHaveBeenCalledOnce();
    },
  );

  const runningEnvironment = () => {
    const idle = connectorOf("expired");
    return environmentOf({
      status: "ready",
      connector: {
        ...idle,
        sessions: idle.sessions.map((session) => ({
          ...session,
          login: { ...idleLogin, state: "running", mode: "device-code" },
        })),
      },
    });
  };

  it("reads the machine again when the wait drops, and waits once more only if it still shows the sign-in running", async () => {
    using _desktop = installDesktop(awsState({ sessions: [signedIn] }));
    const machines = fakeMachines([runningEnvironment()]);
    const ended = Promise.withResolvers<MachineAwsLogin>();
    machines.source.waitForSignIn
      .mockRejectedValueOnce(new Error(SECRET))
      .mockReturnValue(ended.promise);
    machines.source.refresh.mockImplementation(() => machines.set([runningEnvironment()]));
    await using screen = await renderWith(machines);

    await vi.waitFor(() => expect(machines.source.waitForSignIn).toHaveBeenCalledTimes(2), {
      timeout: 3_000,
    });
    expect(machines.source.refresh).toHaveBeenCalledExactlyOnceWith(RENDER);
    expect(screen.container.textContent).not.toContain("abc123");
    expect(screen.container.textContent).not.toContain("AccessDenied");

    machines.source.refresh.mockImplementation(() => machines.set([validEnvironment]));
    await act(async () => ended.resolve(endedLogin("succeeded")));
    await expect.element(environmentRow()).toMatchTextContent("Válida");
    expect(machines.source.waitForSignIn).toHaveBeenCalledTimes(2);
  });

  /** A source that maps its environments again on every render: a new array around the same reads. */
  function WithRemappedMachines({ machines }: { readonly machines: FakeMachines }) {
    const environments = useSyncExternalStore(machines.subscribe, machines.snapshot);
    return (
      <CloudConnectionsSettings
        machineAws={{ ...machines.source, environments: [...environments] }}
      />
    );
  }

  it("does not poll a failing machine again until that environment is read again", async () => {
    using _desktop = installDesktop(awsState({ sessions: [signedIn] }));
    const failing = runningEnvironment();
    const other: MachineAwsEnvironment = {
      ...expiredEnvironment,
      environmentId: EnvironmentId.make("build-box"),
      label: "Build box",
    };
    const machines = fakeMachines([failing, other]);
    const reopened = Promise.withResolvers<MachineAwsLogin>();
    // Bounded, so a loop shows as extra calls instead of a test that never ends.
    machines.source.waitForSignIn
      .mockRejectedValueOnce(new Error(SECRET))
      .mockReturnValue(reopened.promise);
    machines.source.refresh.mockImplementation(() => machines.set([runningEnvironment(), other]));
    await using screen = await render(<WithRemappedMachines machines={machines} />, {
      locale: "pt-BR",
    });
    await expect
      .element(screen.getByText("O login não foi concluído", { exact: true }))
      .toBeVisible();

    // The other environment is read again; the failing one is not.
    await act(async () => machines.set([failing, { ...other, read: { ...other.read } }]));
    expect(machines.source.waitForSignIn).toHaveBeenCalledOnce();
    expect(machines.source.refresh).not.toHaveBeenCalled();
    expect(screen.container.textContent).not.toContain("abc123");

    await vi.waitFor(() => expect(machines.source.waitForSignIn).toHaveBeenCalledTimes(2), {
      timeout: 3_000,
    });
    expect(machines.source.refresh).toHaveBeenCalledExactlyOnceWith(RENDER);
  });

  it("gives a dropping wait three tries, backing off, until the person asks again", async () => {
    using _timers = fakeTimers();
    using _desktop = installDesktop(awsState({ sessions: [signedIn] }));
    const machines = fakeMachines([runningEnvironment()]);
    machines.source.waitForSignIn.mockRejectedValue(new Error(SECRET));
    machines.source.refresh.mockImplementation(() => machines.set([runningEnvironment()]));
    await using screen = await renderWith(machines);
    const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
    const waits = () => machines.source.waitForSignIn.mock.calls.length;

    await pass(999);
    expect(waits()).toBe(1);
    await pass(1);
    expect(waits()).toBe(2);
    await pass(1_999);
    expect(waits()).toBe(2);
    await pass(1);
    expect(waits()).toBe(3);
    await pass(60_000);
    expect(waits()).toBe(3);
    expect(machines.source.refresh).toHaveBeenCalledTimes(2);
    await expect
      .element(screen.getByText("O login não foi concluído", { exact: true }))
      .toBeVisible();
    await expect
      .element(environmentRow().getByRole("button", { name: "Entrar de novo", exact: true }))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("abc123");

    await userEvent.click(button("Atualizar"));
    expect(waits()).toBe(4);
    const reads = machines.source.refresh.mock.calls.length;

    // Leaving the page drops the pending re-read.
    await screen.unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(machines.source.refresh).toHaveBeenCalledTimes(reads);
  });

  it.each([{ how: "the cancel fails" }, { how: "the sign-in is refused" }])(
    "waits again when $how and the machine still shows the sign-in running",
    async ({ how }) => {
      using _desktop = installDesktop(awsState({ sessions: [signedIn] }));
      const machines = fakeMachines([expiredEnvironment]);
      const ended = Promise.withResolvers<MachineAwsLogin>();
      const refused = how === "the sign-in is refused";
      if (refused) {
        machines.source.signIn.mockRejectedValue(new Error(SECRET));
      } else {
        machines.source.signIn.mockResolvedValue(runningLogin(true));
        machines.source.cancelSignIn.mockRejectedValue(new Error(SECRET));
      }
      machines.source.waitForSignIn.mockReturnValue(ended.promise);
      machines.source.refresh.mockImplementation(() => machines.set([runningEnvironment()]));
      await using screen = await renderWith(machines);

      await userEvent.click(
        environmentRow().getByRole("button", { name: "Entrar de novo", exact: true }),
      );
      if (!refused) await userEvent.click(button("Cancelar"));

      const waits = refused ? 1 : 2;
      await vi.waitFor(() => expect(machines.source.waitForSignIn).toHaveBeenCalledTimes(waits));
      expect(machines.source.refresh).toHaveBeenCalledExactlyOnceWith(RENDER);
      expect(machines.source.waitForSignIn.mock.calls.at(-1)?.[2].aborted).toBe(false);
      expect(screen.container.textContent).not.toContain("abc123");
      expect(screen.container.textContent).not.toContain("AccessDenied");

      machines.source.refresh.mockImplementation(() => machines.set([validEnvironment]));
      await act(async () => ended.resolve(endedLogin("succeeded")));
      await expect.element(environmentRow()).toMatchTextContent("Válida");
    },
  );

  it("releases the wait when the page goes away, and nothing it settles later reaches the machine", async () => {
    using _desktop = installDesktop(awsState({ sessions: [signedIn] }));
    const machines = fakeMachines([runningEnvironment()]);
    const ended = Promise.withResolvers<MachineAwsLogin>();
    machines.source.waitForSignIn.mockReturnValue(ended.promise);
    await using screen = await renderWith(machines);
    await vi.waitFor(() => expect(machines.source.waitForSignIn).toHaveBeenCalledOnce());
    const waitSignal = machines.source.waitForSignIn.mock.calls[0]?.[2];
    expect(waitSignal?.aborted).toBe(false);

    await screen.unmount();
    expect(waitSignal?.aborted).toBe(true);

    ended.resolve(endedLogin("succeeded"));
    await Promise.resolve();
    expect(machines.source.refresh).not.toHaveBeenCalled();
    await screen[Symbol.asyncDispose]();
  });

  it("returns the row to its earlier state, without an alert, when the person cancels", async () => {
    using _desktop = installDesktop(awsState({ sessions: [signedIn] }));
    const machines = fakeMachines([expiredEnvironment]);
    const ended = Promise.withResolvers<MachineAwsLogin>();
    machines.source.signIn.mockResolvedValue(runningLogin(true));
    machines.source.waitForSignIn.mockReturnValue(ended.promise);
    await using screen = await renderWith(machines);
    await userEvent.click(
      environmentRow().getByRole("button", { name: "Entrar de novo", exact: true }),
    );
    await expect.element(screen.getByText("ABCD-EFGH", { exact: true })).toBeVisible();

    const waitSignal = machines.source.waitForSignIn.mock.calls[0]?.[2];
    expect(waitSignal?.aborted).toBe(false);

    await userEvent.click(button("Cancelar"));
    await act(async () => ended.resolve(endedLogin("canceled")));

    expect(waitSignal?.aborted).toBe(true);
    expect(machines.source.cancelSignIn).toHaveBeenCalledExactlyOnceWith(RENDER, "acme");
    expect(machines.source.refresh).toHaveBeenCalledWith(RENDER);
    await expect.element(screen.getByText("ABCD-EFGH", { exact: true })).not.toBeInTheDocument();
    await expect.element(environmentRow()).toMatchTextContent("Expirada");
    expect(screen.container.textContent).not.toContain("O login não foi concluído");
    expect(screen.container.textContent).not.toContain("O código expirou");
  });

  it("reads every machine again on Atualizar and only the unreadable one on Tentar de novo", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn] }));
    const machines = fakeMachines([environmentOf({ status: "unreadable" })]);
    await using screen = await renderWith(machines);
    await expect
      .element(screen.getByText(/Não foi possível ler as sessões de Render scenarios\./))
      .toBeVisible();

    await userEvent.click(button("Tentar de novo"));
    expect(machines.source.refresh).toHaveBeenCalledExactlyOnceWith(RENDER);
    expect(desktop.controlAws).not.toHaveBeenCalled();

    await userEvent.click(button("Atualizar"));
    expect(desktop.controlAws).toHaveBeenLastCalledWith({ action: "import" });
    expect(machines.source.refresh).toHaveBeenLastCalledWith();
  });
});
