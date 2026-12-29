import {
  DEFAULT_CLIENT_SETTINGS,
  DesktopVpnProfileId,
  EnvironmentId,
  type DesktopBridge,
  type DesktopVpnAction,
  type DesktopVpnConnection,
  type DesktopVpnProfileEntry,
  type DesktopVpnState,
} from "@t3tools/contracts";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { toastManager } from "../ui/toast";
import type { VpnSectionActions, VpnSectionView } from "./connectionsView";
import { useVpnConnections } from "./useVpnConnections";

const entry = (
  connection: DesktopVpnConnection = { phase: "disconnected" },
  overrides: Partial<DesktopVpnProfileEntry> = {},
): DesktopVpnProfileEntry => ({
  id: DesktopVpnProfileId.make("empresa-prod"),
  name: "empresa-prod",
  fileName: "empresa-prod.ovpn",
  importedAt: "2026-12-18T12:00:00.000Z",
  federated: false,
  needsCredentials: true,
  credentials: "ask",
  credentialsStored: false,
  connection,
  ...overrides,
});

const vpnState = (overrides: Partial<DesktopVpnState> = {}): DesktopVpnState => ({
  status: "ready",
  helper: "approved",
  profiles: [entry()],
  importRefusal: null,
  problem: null,
  environments: [],
  bindings: [],
  ...overrides,
});

const ENV = EnvironmentId.make("env-1");
const ENVIRONMENTS = [{ environmentId: ENV, label: "Workstation (SSH)" }] as const;

interface DesktopOptions {
  readonly getState?: () => Promise<DesktopVpnState>;
  readonly control?: (action: DesktopVpnAction) => Promise<DesktopVpnState>;
  readonly saveSettings?: () => Promise<void>;
}

/** A desktop bridge that answers with `initial` unless the test says otherwise. */
function installDesktop(initial: DesktopVpnState, options: DesktopOptions = {}) {
  const previous = window.desktopBridge;
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  let push: ((value: DesktopVpnState) => void) | undefined;
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((listener: (value: DesktopVpnState) => void) => {
    push = listener;
    return unsubscribe;
  });
  const controlVpn = vi.fn(options.control ?? (async () => initial));
  const bridge: Partial<DesktopBridge> = {
    getVpnState: options.getState ?? (async () => initial),
    controlVpn,
    onVpnState: subscribe,
    setClientSettings: options.saveSettings ?? (async () => undefined),
  };
  window.desktopBridge = bridge as DesktopBridge;
  return {
    controlVpn,
    subscribe,
    unsubscribe,
    pushState: (value: DesktopVpnState) => act(async () => push?.(value)),
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      vi.restoreAllMocks();
    },
  };
}

/** A call that stays pending until the test settles it. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

interface Hooked {
  view: VpnSectionView | null;
  actions: VpnSectionActions | null;
}

function Probe({ onResult }: { readonly onResult: (result: Hooked) => void }) {
  const { view, actions } = useVpnConnections(ENVIRONMENTS);
  useEffect(() => {
    onResult({ view, actions });
  });
  return null;
}

const mount = async () => {
  const hooked: Hooked = { view: null, actions: null };
  const screen = await render(<Probe onResult={(result) => Object.assign(hooked, result)} />);
  return { hooked, screen, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
};

const actionsOf = (hooked: Hooked): VpnSectionActions => {
  if (hooked.actions === null) throw new Error("the hook did not render");
  return hooked.actions;
};

const firstProfile = (hooked: Hooked) => {
  const profile = hooked.view?.profiles[0];
  if (profile === undefined) throw new Error("the hook drew no profile");
  return profile;
};

const titles = (toast: { mock: { calls: readonly (readonly unknown[])[] } }) =>
  toast.mock.calls.map(([options]) => (options as { title?: unknown }).title);

describe("useVpnConnections subscription", () => {
  it("maps what the desktop published, then each push", async () => {
    using desktop = installDesktop(vpnState());
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.profiles).toHaveLength(1));
    await desktop.pushState(
      vpnState({
        profiles: [
          entry(),
          entry({ phase: "connecting" }, { id: DesktopVpnProfileId.make("lab"), name: "lab" }),
        ],
      }),
    );
    expect(mounted.hooked.view?.profiles.map((profile) => profile.id)).toEqual([
      "empresa-prod",
      "lab",
    ]);
  });

  it("lets a push beat a late first read", async () => {
    const late = deferred<DesktopVpnState>();
    using desktop = installDesktop(vpnState(), { getState: () => late.promise });
    await using mounted = await mount();
    await desktop.pushState(vpnState({ profiles: [entry({ phase: "connecting" })] }));
    await act(async () => late.resolve(vpnState()));
    expect(firstProfile(mounted.hooked).phase).toBe("connecting");
  });

  it("subscribes once and stops when the section goes away", async () => {
    using desktop = installDesktop(vpnState());
    const mounted = await mount();
    expect(desktop.subscribe).toHaveBeenCalledOnce();
    await mounted.screen.unmount();
    expect(desktop.unsubscribe).toHaveBeenCalledOnce();
    await mounted.screen[Symbol.asyncDispose]();
  });

  it("has no view while the desktop reports the module disabled", async () => {
    using _desktop = installDesktop(vpnState({ status: "disabled", profiles: [] }));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.actions).not.toBeNull());
    expect(mounted.hooked.view).toBeNull();
  });

  it("moves the since-span once a minute", async () => {
    using _clock = fakeTimers();
    vi.setSystemTime(Date.parse("2026-12-19T14:14:00.000Z"));
    using _desktop = installDesktop(
      vpnState({
        profiles: [entry({ phase: "connected", ip: null, since: "2026-12-19T14:02:00.000Z" })],
      }),
    );
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    expect(firstProfile(mounted.hooked).connected?.sinceSpan).toBe("12 min");
    await act(async () => void vi.advanceTimersByTime(60_000));
    expect(firstProfile(mounted.hooked).connected?.sinceSpan).toBe("13 min");
  });
});

describe("useVpnConnections actions", () => {
  it("connects by profile id, once for a double click", async () => {
    const reply = deferred<DesktopVpnState>();
    using desktop = installDesktop(vpnState(), { control: () => reply.promise });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    actionsOf(mounted.hooked).onConnect("empresa-prod");
    actionsOf(mounted.hooked).onConnect("empresa-prod");
    expect(desktop.controlVpn).toHaveBeenCalledExactlyOnceWith({
      action: "connect",
      profileId: "empresa-prod",
    });
    await act(async () => reply.resolve(vpnState()));
    actionsOf(mounted.hooked).onConnect("empresa-prod");
    expect(desktop.controlVpn).toHaveBeenCalledTimes(2);
  });

  it("answers with exactly what was typed, never remembers it, and sends no second answer while pending", async () => {
    const reply = deferred<DesktopVpnState>();
    const asking = vpnState({
      profiles: [
        entry({
          phase: "awaiting-input",
          prompt: { kind: "auth", challenge: null, echo: false },
        }),
      ],
    });
    using desktop = installDesktop(asking, { control: () => reply.promise });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    const answer = { username: "maria", password: "not-a-real-password" };
    await act(async () => actionsOf(mounted.hooked).onAnswer("empresa-prod", answer));
    actionsOf(mounted.hooked).onAnswer("empresa-prod", answer);
    expect(desktop.controlVpn).toHaveBeenCalledExactlyOnceWith({
      action: "answer",
      profileId: "empresa-prod",
      username: "maria",
      password: "not-a-real-password",
      remember: false,
    });
    expect(firstProfile(mounted.hooked).answering).toBe(true);
    await act(async () => reply.resolve(asking));
    expect(firstProfile(mounted.hooked).answering).toBe(false);
  });

  it("toasts an answer the desktop did not accept and keeps the prompt", async () => {
    const asking = vpnState({
      profiles: [
        entry({ phase: "awaiting-input", prompt: { kind: "auth", challenge: null, echo: false } }),
      ],
    });
    using _desktop = installDesktop(asking, {
      control: async () => ({ ...asking, problem: "invalid-answer" }),
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await act(async () =>
      actionsOf(mounted.hooked).onAnswer("empresa-prod", { password: "not-a-real-password" }),
    );
    await vi.waitFor(() => expect(titles(toast)).toEqual(["The sign-in answer was not accepted."]));
    expect(firstProfile(mounted.hooked).prompt).not.toBeNull();
  });

  it("cancels and disconnects while a connect is still pending, once per double click", async () => {
    const connect = deferred<DesktopVpnState>();
    using desktop = installDesktop(vpnState(), {
      control: (action) =>
        action.action === "connect" ? connect.promise : Promise.resolve(vpnState()),
    });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    actionsOf(mounted.hooked).onConnect("empresa-prod");
    actionsOf(mounted.hooked).onCancel("empresa-prod");
    actionsOf(mounted.hooked).onCancel("empresa-prod");
    actionsOf(mounted.hooked).onDisconnect("empresa-prod");
    expect(desktop.controlVpn.mock.calls.map(([action]) => action)).toEqual([
      { action: "connect", profileId: "empresa-prod" },
      { action: "disconnect", profileId: "empresa-prod" },
    ]);
    await act(async () => connect.resolve(vpnState()));
  });

  it("imports with exactly the import action, and is importing only while it is pending", async () => {
    const picker = deferred<DesktopVpnState>();
    using desktop = installDesktop(vpnState({ profiles: [] }), { control: () => picker.promise });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    expect(mounted.hooked.view?.importing).toBe(false);
    await act(async () => actionsOf(mounted.hooked).onImportProfile());
    actionsOf(mounted.hooked).onImportProfile();
    expect(desktop.controlVpn).toHaveBeenCalledExactlyOnceWith({ action: "import" });
    expect(mounted.hooked.view?.importing).toBe(true);
    await act(async () => picker.resolve(vpnState({ profiles: [] })));
    expect(mounted.hooked.view?.importing).toBe(false);
  });

  it("shows a fixed message for a problem, and one for the helper that is not in this build", async () => {
    let reply = vpnState({ problem: "other-vpn-active" });
    using _desktop = installDesktop(vpnState(), { control: async () => reply });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await act(async () => actionsOf(mounted.hooked).onConnect("empresa-prod"));
    await vi.waitFor(() => expect(titles(toast)).toEqual(["Disconnect the other VPN first."]));

    reply = vpnState({ problem: "helper-not-approved", helper: "not-installed" });
    await act(async () => actionsOf(mounted.hooked).onConnect("empresa-prod"));
    await vi.waitFor(() =>
      expect(titles(toast).at(-1)).toBe("The VPN helper is not installed in this build."),
    );

    reply = vpnState({ problem: "helper-not-approved", helper: "approval-pending" });
    await act(async () => actionsOf(mounted.hooked).onConnect("empresa-prod"));
    await vi.waitFor(() =>
      expect(titles(toast).at(-1)).toBe("Approve the VPN helper in macOS first."),
    );

    reply = vpnState({ problem: "helper-not-approved", helper: "outside-applications" });
    await act(async () => actionsOf(mounted.hooked).onConnect("empresa-prod"));
    await vi.waitFor(() =>
      expect(titles(toast).at(-1)).toBe("Open Ahrena Code from Applications to use the VPN."),
    );
  });

  it("never shows the text of a rejection", async () => {
    using _desktop = installDesktop(vpnState(), {
      control: async () => {
        throw new Error("secret detail from the helper at /Users/maria/x.ovpn");
      },
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await act(async () => actionsOf(mounted.hooked).onConnect("empresa-prod"));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce());
    expect(JSON.stringify(toast.mock.calls)).not.toContain("secret detail");
    expect(titles(toast)).toEqual(["Could not access the local VPN. Try again."]);
  });
});

describe("useVpnConnections helper check", () => {
  const pending = vpnState({ helper: "approval-pending" });

  it("checks again when the window regains focus while approval is pending", async () => {
    using desktop = installDesktop(pending, {
      control: async () => vpnState({ helper: "approved" }),
    });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.helper).toBe("pending"));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(desktop.controlVpn).toHaveBeenCalledExactlyOnceWith({ action: "check-helper" });
    await vi.waitFor(() => expect(mounted.hooked.view?.helper).toBe("approved"));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(desktop.controlVpn).toHaveBeenCalledOnce();
  });

  it("does not check on focus when nothing is pending", async () => {
    using desktop = installDesktop(vpnState());
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(desktop.controlVpn).not.toHaveBeenCalled();
  });

  it("never swallows a click on Check again behind a check made on focus", async () => {
    const background = deferred<DesktopVpnState>();
    using desktop = installDesktop(pending, { control: () => background.promise });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.helper).toBe("pending"));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    actionsOf(mounted.hooked).onCheckHelperAgain();
    expect(desktop.controlVpn).toHaveBeenCalledTimes(2);
    await act(async () => background.resolve(pending));
  });

  it("opens System Settings", async () => {
    using desktop = installDesktop(pending);
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    actionsOf(mounted.hooked).onOpenSystemSettings();
    expect(desktop.controlVpn).toHaveBeenCalledExactlyOnceWith({ action: "open-helper-settings" });
  });
});

describe("useVpnConnections environment links", () => {
  it("links an environment in the client setting, by profile name", async () => {
    using _desktop = installDesktop(
      vpnState({ environments: [{ environmentId: ENV, label: "Workstation (SSH)" }] }),
    );
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.environments).toHaveLength(1));
    await act(async () => actionsOf(mounted.hooked).onLinkEnvironment("env-1", "empresa-prod"));
    expect(getClientSettings().localVpnEnvironmentBindings).toEqual([
      { environmentId: "env-1", profileName: "empresa-prod" },
    ]);
    expect(mounted.hooked.view?.environments[0]?.profileName).toBe("empresa-prod");
    await act(async () => actionsOf(mounted.hooked).onLinkEnvironment("env-1", null));
    expect(getClientSettings().localVpnEnvironmentBindings).toEqual([]);
  });

  it("drops the links of a profile once its removal succeeded, and not before", async () => {
    const removed = vpnState({ profiles: [] });
    let reply = vpnState({ problem: "busy" });
    using desktop = installDesktop(vpnState(), { control: async () => reply });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await act(async () => actionsOf(mounted.hooked).onLinkEnvironment("env-1", "empresa-prod"));
    await act(async () => actionsOf(mounted.hooked).onRemoveProfile("empresa-prod"));
    expect(desktop.controlVpn).toHaveBeenLastCalledWith({
      action: "remove",
      profileId: "empresa-prod",
    });
    expect(getClientSettings().localVpnEnvironmentBindings).toHaveLength(1);

    reply = removed;
    await act(async () => actionsOf(mounted.hooked).onRemoveProfile("empresa-prod"));
    expect(getClientSettings().localVpnEnvironmentBindings).toEqual([]);
  });
});

describe("useVpnConnections links written at save time", () => {
  const twoProfiles = vpnState({
    profiles: [
      entry(),
      entry({ phase: "disconnected" }, { id: DesktopVpnProfileId.make("lab"), name: "lab" }),
    ],
  });
  const ENV_2 = EnvironmentId.make("env-2");

  it("keeps a link made while a removal waits", async () => {
    const removal = deferred<DesktopVpnState>();
    using _desktop = installDesktop(twoProfiles, { control: () => removal.promise });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await act(async () => actionsOf(mounted.hooked).onLinkEnvironment(ENV, "empresa-prod"));
    await act(async () => actionsOf(mounted.hooked).onRemoveProfile("empresa-prod"));
    await act(async () => actionsOf(mounted.hooked).onLinkEnvironment(ENV_2, "lab"));
    await act(async () =>
      removal.resolve(vpnState({ profiles: [twoProfiles.profiles[1] as DesktopVpnProfileEntry] })),
    );
    await vi.waitFor(() =>
      expect(getClientSettings().localVpnEnvironmentBindings).toEqual([
        { environmentId: ENV_2, profileName: "lab" },
      ]),
    );
  });

  it("says the link was not saved, not that the VPN was unreachable, when the save fails", async () => {
    using _desktop = installDesktop(twoProfiles, {
      saveSettings: async () => {
        throw new Error("disk full at /Users/maria/settings.json");
      },
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await act(async () => actionsOf(mounted.hooked).onLinkEnvironment(ENV, "lab"));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce());
    expect(titles(toast)).toEqual(["Could not save the VPN link. Try again."]);
    expect(JSON.stringify(toast.mock.calls)).not.toContain("disk full");
  });

  it.each([
    ["is disabled", vpnState({ status: "disabled", profiles: [] })],
    ["could not read its storage", vpnState({ problem: "storage-unavailable", profiles: [] })],
  ])("keeps the links when the removal answer %s and lists no profile", async (_name, answer) => {
    using desktop = installDesktop(twoProfiles, { control: async () => answer });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await act(async () => actionsOf(mounted.hooked).onLinkEnvironment(ENV, "empresa-prod"));
    await act(async () => actionsOf(mounted.hooked).onRemoveProfile("empresa-prod"));
    expect(desktop.controlVpn).toHaveBeenLastCalledWith({
      action: "remove",
      profileId: "empresa-prod",
    });
    // The answer is applied and any follow-up write has been queued and run.
    await act(async () => {});
    await act(async () => {});
    expect(getClientSettings().localVpnEnvironmentBindings).toEqual([
      { environmentId: ENV, profileName: "empresa-prod" },
    ]);
  });
});

describe("useVpnConnections user name of a retry", () => {
  const asking = entry({
    phase: "awaiting-input",
    prompt: { kind: "auth", challenge: null, echo: false },
  });
  const answered = async (desktop: ReturnType<typeof installDesktop>, hooked: Hooked) => {
    await desktop.pushState(vpnState({ profiles: [asking] }));
    await act(async () =>
      actionsOf(hooked).onAnswer("empresa-prod", { username: "maria", password: "not-real" }),
    );
  };

  it("refills it through the states between a refusal and the new dialog", async () => {
    using desktop = installDesktop(vpnState(), {
      control: async () => vpnState({ profiles: [entry({ phase: "connecting" })] }),
    });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await answered(desktop, mounted.hooked);
    await desktop.pushState(
      vpnState({ profiles: [entry({ phase: "error", reason: "auth_failed" })] }),
    );
    await desktop.pushState(vpnState({ profiles: [entry({ phase: "connecting" })] }));
    await desktop.pushState(vpnState({ profiles: [asking] }));
    expect(firstProfile(mounted.hooked).previousUsername).toBe("maria");
  });

  it("refills it when a refusal comes after a reconnect", async () => {
    using desktop = installDesktop(vpnState(), {
      control: async () => vpnState({ profiles: [entry({ phase: "connecting" })] }),
    });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await answered(desktop, mounted.hooked);
    await desktop.pushState(
      vpnState({
        profiles: [entry({ phase: "reconnecting", since: "2026-12-20T10:00:00.000Z" })],
      }),
    );
    await desktop.pushState(
      vpnState({ profiles: [entry({ phase: "error", reason: "auth_failed", dropped: true })] }),
    );
    await desktop.pushState(vpnState({ profiles: [asking] }));
    expect(firstProfile(mounted.hooked).previousUsername).toBe("maria");
  });

  it.each<[string, DesktopVpnConnection]>([
    ["connects", { phase: "connected", ip: null, since: "2026-12-20T10:00:00.000Z" }],
    ["goes idle", { phase: "disconnected" }],
    ["fails for another reason", { phase: "error", reason: "engine_exited" }],
  ])("forgets it once the profile %s", async (_name, ended) => {
    using desktop = installDesktop(vpnState(), {
      control: async () => vpnState({ profiles: [entry({ phase: "connecting" })] }),
    });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await answered(desktop, mounted.hooked);
    await desktop.pushState(vpnState({ profiles: [entry(ended)] }));
    await desktop.pushState(vpnState({ profiles: [asking] }));
    expect(firstProfile(mounted.hooked).previousUsername).toBeNull();
  });

  it("forgets it when the person cancels", async () => {
    using desktop = installDesktop(vpnState(), {
      control: async () => vpnState({ profiles: [entry({ phase: "connecting" })] }),
    });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await answered(desktop, mounted.hooked);
    await act(async () => actionsOf(mounted.hooked).onCancel("empresa-prod"));
    await desktop.pushState(vpnState({ profiles: [asking] }));
    expect(firstProfile(mounted.hooked).previousUsername).toBeNull();
  });
});

describe("useVpnConnections first read", () => {
  it("shows an unreadable view with one toast, reads again on demand, and lets a good read replace it", async () => {
    let read: () => Promise<DesktopVpnState> = () => Promise.reject(new Error("no answer"));
    using desktop = installDesktop(vpnState(), { getState: () => read() });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.unreadable).toBe(true));
    expect(mounted.hooked.view?.profiles).toEqual([]);
    await act(async () => actionsOf(mounted.hooked).onReadAgain());
    expect(mounted.hooked.view?.unreadable).toBe(true);
    expect(titles(toast)).toEqual(["Could not access the local VPN. Try again."]);

    read = async () => vpnState();
    await act(async () => actionsOf(mounted.hooked).onReadAgain());
    await vi.waitFor(() => expect(mounted.hooked.view?.unreadable).toBe(false));
    expect(mounted.hooked.view?.profiles).toHaveLength(1);
    expect(desktop.controlVpn).not.toHaveBeenCalled();
  });

  it("lets a push replace the unreadable view", async () => {
    using desktop = installDesktop(vpnState(), { getState: () => Promise.reject(new Error("x")) });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.unreadable).toBe(true));
    await desktop.pushState(vpnState());
    expect(mounted.hooked.view?.unreadable).toBe(false);
    expect(mounted.hooked.view?.profiles).toHaveLength(1);
  });
});
