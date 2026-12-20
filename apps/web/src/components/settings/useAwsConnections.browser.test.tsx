import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsAction,
  type DesktopAwsSessionEntry,
  type DesktopAwsState,
  type DesktopBridge,
} from "@t3tools/contracts";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { toastManager } from "../ui/toast";
import type { AwsSectionActions, AwsSectionView } from "./connectionsView";
import { useAwsConnections } from "./useAwsConnections";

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

const awsState = (overrides: Partial<DesktopAwsState> = {}): DesktopAwsState => ({
  status: "idle",
  sessions: [],
  importable: [],
  flow: null,
  problem: null,
  ...overrides,
});

const waitingForCode = (expiresAt: string): DesktopAwsState =>
  awsState({
    status: "signing-in",
    sessions: [entry({ status: "signing-in" })],
    flow: {
      sessionId: "acme",
      step: "device-code",
      deviceCode: {
        userCode: "ABCD-EFGH",
        verificationUri: "https://device.sso.sa-east-1.amazonaws.com/",
        expiresAt,
      },
      accounts: [],
      selectedAccountId: null,
      roles: [],
    },
  });

interface DesktopOptions {
  readonly getState?: () => Promise<DesktopAwsState>;
  readonly control?: (action: DesktopAwsAction) => Promise<DesktopAwsState>;
}

/** A desktop bridge that answers with `initial` unless the test says otherwise. */
function installDesktop(initial: DesktopAwsState, options: DesktopOptions = {}) {
  const previous = window.desktopBridge;
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  let push: ((value: DesktopAwsState) => void) | undefined;
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((listener: (value: DesktopAwsState) => void) => {
    push = listener;
    return unsubscribe;
  });
  const controlAws = vi.fn(options.control ?? (async () => initial));
  const bridge: Partial<DesktopBridge> = {
    getAwsState: options.getState ?? (async () => initial),
    controlAws,
    onAwsState: subscribe,
    openExternal: vi.fn(async () => true),
  };
  window.desktopBridge = bridge as DesktopBridge;
  return {
    controlAws,
    subscribe,
    unsubscribe,
    pushState: (value: DesktopAwsState) => act(async () => push?.(value)),
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
      vi.restoreAllMocks();
    },
  };
}

/** Freezes the clock the countdown reads for one test; only `Date` is replaced. */
const setNow = (ms: number): Disposable => {
  vi.setSystemTime(ms);
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
};

/** What the hook returned on its latest render. */
interface Hooked {
  view: AwsSectionView | null;
  actions: AwsSectionActions | null;
}

function Probe({ onResult }: { readonly onResult: (result: Hooked) => void }) {
  const { view, actions } = useAwsConnections();
  useEffect(() => {
    onResult({ view, actions });
  });
  return null;
}

const mount = async () => {
  const hooked: Hooked = { view: null, actions: null };
  const screen = await render(<Probe onResult={(result) => Object.assign(hooked, result)} />, {
    locale: "pt-BR",
  });
  return { hooked, screen, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
};

const firstSession = (hooked: Hooked) => {
  const session = hooked.view?.sessions[0];
  if (session === undefined) throw new Error("the hook drew no session");
  return session;
};

const actionsOf = (hooked: Hooked): AwsSectionActions => {
  if (hooked.actions === null) throw new Error("the hook did not render");
  return hooked.actions;
};

describe("useAwsConnections subscription", () => {
  it("draws nothing until the desktop answers, then maps what it published", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.sessions).toHaveLength(1));
    expect(firstSession(mounted.hooked)).toMatchObject({
      name: "acme",
      state: { kind: "no-session" },
    });
    await desktop.pushState(awsState({ sessions: [entry(), entry({ id: "lab" })] }));
    expect(mounted.hooked.view?.sessions.map((session) => session.name)).toEqual(["acme", "lab"]);
  });

  it("subscribes once and stops when the section goes away", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }));
    const mounted = await mount();
    expect(desktop.subscribe).toHaveBeenCalledOnce();
    await mounted.screen.unmount();
    expect(desktop.unsubscribe).toHaveBeenCalledOnce();
    await mounted.screen[Symbol.asyncDispose]();
  });

  it("has no view while the desktop reports the AWS module disabled", async () => {
    using _desktop = installDesktop(awsState({ status: "disabled" }));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.actions).not.toBeNull());
    expect(mounted.hooked.view).toBeNull();
  });
});

describe("useAwsConnections device-code countdown", () => {
  const SHOWN_AT = Date.parse("2026-12-19T14:00:00.000Z");

  it("counts down to the expiry the desktop published, and keeps counting after a remount", async () => {
    using _clock = setNow(SHOWN_AT);
    using _desktop = installDesktop(waitingForCode("2026-12-19T14:02:00.000Z"));
    const first = await mount();
    await vi.waitFor(() => expect(first.hooked.view).not.toBeNull());
    expect(firstSession(first.hooked).state).toMatchObject({
      kind: "signing-in",
      codeRemaining: "2:00",
    });
    await first.screen[Symbol.asyncDispose]();

    // A second instance of the hook has never seen the code appear; it must not start over.
    vi.setSystemTime(SHOWN_AT + 30_000);
    await using second = await mount();
    await vi.waitFor(() => expect(second.hooked.view).not.toBeNull());
    expect(firstSession(second.hooked).state).toMatchObject({ codeRemaining: "1:30" });
  });
});

describe("useAwsConnections actions", () => {
  it("adds a session named after the start URL, then signs it in", async () => {
    using desktop = installDesktop(awsState());
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    actionsOf(mounted.hooked).onAddSession({
      startUrl: "https://acme.awsapps.com/start",
      region: "sa-east-1",
    });
    await vi.waitFor(() => expect(desktop.controlAws).toHaveBeenCalledTimes(2));
    expect(desktop.controlAws.mock.calls.map(([action]) => action)).toEqual([
      {
        action: "add-session",
        sessionId: "acme",
        startUrl: "https://acme.awsapps.com/start",
        region: "sa-east-1",
      },
      { action: "sign-in", sessionId: "acme" },
    ]);
  });

  it("sends each of the section's actions as the contract's action", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    const sent = async (run: (actions: AwsSectionActions) => void) => {
      desktop.controlAws.mockClear();
      run(actionsOf(mounted.hooked));
      await vi.waitFor(() => expect(desktop.controlAws).toHaveBeenCalledOnce());
      return desktop.controlAws.mock.calls[0]?.[0];
    };
    expect(await sent((actions) => actions.onSignIn("acme"))).toEqual({
      action: "sign-in",
      sessionId: "acme",
    });
    expect(await sent((actions) => actions.onCancelSignIn("acme"))).toEqual({
      action: "cancel",
      sessionId: "acme",
    });
    expect(await sent((actions) => actions.onSignOut("acme"))).toEqual({
      action: "sign-out",
      sessionId: "acme",
    });
    expect(await sent((actions) => actions.onRemoveSession("acme"))).toEqual({
      action: "remove-session",
      sessionId: "acme",
    });
    expect(await sent((actions) => actions.onImportFromConfig())).toEqual({ action: "import" });
    expect(
      await sent((actions) =>
        actions.onChooseAccountAndRole({
          sessionName: "acme",
          accountId: "123456789012",
          role: "Admin",
        }),
      ),
    ).toEqual({
      action: "select-role",
      sessionId: "acme",
      accountId: "123456789012",
      roleName: "Admin",
    });
  });
});

describe("useAwsConnections failures reach the person as fixed messages", () => {
  it("says the desktop could not be reached, without the rejection's own text", async () => {
    using _desktop = installDesktop(awsState(), {
      getState: async () => {
        throw new Error("ECONNRESET token=sk-live-123");
      },
    });
    const toast = vi.spyOn(toastManager, "add");
    await using _mounted = await mount();
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast).toHaveBeenCalledExactlyOnceWith({
      type: "error",
      title: "Não foi possível acessar o aplicativo desktop.",
    });
  });

  it("says the desktop could not be reached when an action is rejected", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }), {
      control: async () => {
        throw new Error("EPIPE secret-detail");
      },
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    actionsOf(mounted.hooked).onSignIn("acme");
    await vi.waitFor(() => expect(desktop.controlAws).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(JSON.stringify(toast.mock.calls)).not.toContain("secret-detail");
    expect(toast.mock.calls[0]?.[0]).toMatchObject({
      title: "Não foi possível acessar o aplicativo desktop.",
    });
  });

  it("names a problem the desktop reports with a fixed title", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }), {
      control: async () => awsState({ sessions: [entry()], problem: "busy" }),
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    actionsOf(mounted.hooked).onSignIn("acme");
    await vi.waitFor(() => expect(desktop.controlAws).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast.mock.calls[0]?.[0]).toMatchObject({
      type: "error",
      title: "Outra ação AWS está em andamento.",
    });
  });
});

describe("useAwsConnections sign-out confirmation", () => {
  const signedIn = (overrides: Partial<DesktopAwsSessionEntry> = {}) =>
    entry({
      status: "valid",
      expiresAt: "2099-01-01T00:00:00.000Z",
      activeProfile: { accountId: "123456789012", roleName: "Admin" },
      ...overrides,
    });
  const signingOut = () =>
    awsState({
      status: "signing-in",
      sessions: [entry({ status: "signing-in" })],
      flow: {
        sessionId: "acme",
        step: "working",
        deviceCode: null,
        accounts: [],
        selectedAccountId: null,
        roles: [],
      },
    });
  const signedOut = (overrides: Partial<DesktopAwsSessionEntry> = {}) =>
    awsState({ sessions: [entry(overrides)] });
  const confirmations = (toast: { mock: { calls: ReadonlyArray<ReadonlyArray<unknown>> } }) =>
    toast.mock.calls.filter(([toastArgs]) => JSON.stringify(toastArgs).includes("Você saiu"));

  it("confirms once the pushed signed-out state arrives, not on the answer that only started it", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn()] }), {
      control: async () => signingOut(),
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(firstSession(mounted.hooked).state.kind).toBe("valid"));
    actionsOf(mounted.hooked).onSignOut("acme");
    await vi.waitFor(() => expect(desktop.controlAws).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(firstSession(mounted.hooked).state).toMatchObject({
        kind: "choosing",
        accounts: null,
      }),
    );
    expect(toast).not.toHaveBeenCalled();
    await desktop.pushState(signedOut());
    expect(toast).toHaveBeenCalledExactlyOnceWith({ type: "success", title: "Você saiu da AWS" });
    expect(firstSession(mounted.hooked).state).toMatchObject({ kind: "no-session" });
  });

  it("confirms a sign-out made from the tray, which sends no action", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn()] }));
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.sessions).toHaveLength(1));
    await desktop.pushState(signingOut());
    await desktop.pushState(signedOut());
    expect(desktop.controlAws).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledExactlyOnceWith({ type: "success", title: "Você saiu da AWS" });
  });

  it("confirms once when the answer and a push both carry the signed-out state", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn()] }), {
      control: async () => signedOut(),
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.sessions).toHaveLength(1));
    actionsOf(mounted.hooked).onSignOut("acme");
    await vi.waitFor(() => expect(confirmations(toast)).toHaveLength(1));
    await desktop.pushState(signedOut());
    expect(confirmations(toast)).toHaveLength(1);
  });

  it("does not confirm a sign-in that ends signed out with a problem", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn()] }));
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.sessions).toHaveLength(1));
    await desktop.pushState(signingOut());
    await desktop.pushState(signedOut({ problem: "cancelled" }));
    expect(toast).not.toHaveBeenCalled();
  });

  it("does not confirm a session that was removed", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn()] }));
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.sessions).toHaveLength(1));
    await desktop.pushState(awsState());
    expect(toast).not.toHaveBeenCalled();
  });

  it("does not confirm a first state that is already signed out", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }));
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.sessions).toHaveLength(1));
    await desktop.pushState(signedOut());
    expect(toast).not.toHaveBeenCalled();
  });
});
