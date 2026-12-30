import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsAction,
  type DesktopAwsSessionEntry,
  type DesktopAwsState,
  type DesktopBridge,
} from "@t3tools/contracts";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { toastManager } from "../ui/toast";
import type { AwsSectionActions, AwsSectionView } from "./connectionsView";
import { useAwsConnections } from "./useAwsConnections";

const entry = (overrides: Partial<DesktopAwsSessionEntry> = {}): DesktopAwsSessionEntry => ({
  id: "acme",
  setup: { startUrl: "https://acme.awsapps.com/start", region: "us-east-2" },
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
  outOfScope: [],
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
        verificationUri: "https://us-east-2.signin.aws/platform/authorize",
        expiresAt,
      },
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

describe("useAwsConnections session end", () => {
  // The desktop looks at a stopped card only on its own slow tick, and after a sleep not until asked.
  it("asks the desktop to look again once as the end nears, and once when it passes", async () => {
    // The app's Effect connection runtime shares this page and sleeps on setTimeout: with the full
    // set, each advanced minute also runs its polls, and the 18 minutes below outlast the timeout.
    // oxlint-disable-next-line t3code/no-frame-waits-in-browser-tests -- the hook ticks on setInterval and reads Date; faking setTimeout would capture the runtime's timers.
    using _timers = fakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.parse("2026-12-19T14:00:00.000Z"));
    using desktop = installDesktop(
      awsState({
        sessions: [entry({ status: "valid", expiresAt: "2026-12-19T14:16:00.000Z" })],
      }),
    );
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(desktop.controlAws).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(180_000));
    expect(desktop.controlAws).toHaveBeenCalledExactlyOnceWith({ action: "import" });
    await act(() => vi.advanceTimersByTimeAsync(900_000));
    expect(desktop.controlAws.mock.calls).toEqual([[{ action: "import" }], [{ action: "import" }]]);
  });
});

describe("useAwsConnections actions", () => {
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
    expect(await sent((actions) => actions.onImportFromConfig())).toEqual({ action: "import" });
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
