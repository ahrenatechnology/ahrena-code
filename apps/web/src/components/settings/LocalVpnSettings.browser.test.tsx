import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  type DesktopBridge,
  type DesktopVpnState,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render, act } from "../../../test/render";
import "~/index.css";
import { LocalVpnSettings } from "./LocalVpnSettings";

const fixture = vi.hoisted(() => ({
  enabled: true,
  bindings: [] as { environmentId: string; profileName: string }[],
  writes: vi.fn(),
}));
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({
      ...DEFAULT_CLIENT_SETTINGS,
      localVpnIntegrationEnabled: fixture.enabled,
      localVpnEnvironmentBindings: fixture.bindings,
    }),
  updateClientSettings: async (patch: { localVpnEnvironmentBindings: typeof fixture.bindings }) => {
    fixture.writes(patch);
    fixture.bindings = patch.localVpnEnvironmentBindings;
  },
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  useEnvironments: () => ({
    environments: [{ environmentId: "vpn-test", label: "Existing workstation" }],
  }),
}));

function setup(input: {
  enabled: boolean;
  bindings?: { environmentId: string; profileName: string }[];
}) {
  fixture.enabled = input.enabled;
  fixture.bindings = input.bindings ?? [];
  fixture.writes.mockClear();
}

it("renders no VPN control and asks the desktop for nothing while Labs is at its default", async () => {
  setup({ enabled: DEFAULT_CLIENT_SETTINGS.localVpnIntegrationEnabled });
  const previous = window.desktopBridge;
  const getVpnState = vi.fn(() => new Promise<DesktopVpnState>(() => {}));
  const bridge: Partial<DesktopBridge> = { getVpnState, onVpnState: vi.fn() };
  window.desktopBridge = bridge as DesktopBridge;
  using _cleanup = {
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
    },
  };
  await using screen = await render(<LocalVpnSettings />);
  expect(screen.container.textContent).toBe("");
  expect(getVpnState).not.toHaveBeenCalled();
});

it("links without connecting, controls the selected profile, and receives tray state changes", async () => {
  setup({ enabled: true, bindings: [{ environmentId: "vpn-test", profileName: "Atlas" }] });
  const previous = window.desktopBridge;
  let listener: ((state: DesktopVpnState) => void) | undefined;
  let state: DesktopVpnState = {
    status: "available",
    profiles: [
      { name: "Atlas", state: "disconnected" },
      { name: "Orbit", state: "disconnected" },
    ],
    checkedAt: "2026-12-13T12:00:00Z",
    environments: [
      { environmentId: EnvironmentId.make("vpn-test"), label: "Existing workstation" },
    ],
  };
  const refresh = vi.fn(async () => state);
  const control = vi.fn(async (action: { profileName: string; action: string }) => {
    state = {
      ...state,
      profiles: state.profiles.map((profile) =>
        profile.name === action.profileName
          ? { ...profile, state: action.action === "connect" ? "connected" : "disconnected" }
          : profile,
      ),
    };
    return state;
  });
  const unsubscribe = vi.fn();
  const bridge: Partial<DesktopBridge> = {
    getVpnState: async () => ({ ...state, status: "unchecked", profiles: [] }),
    refreshVpnState: refresh,
    controlVpn: control,
    onVpnState: (callback: (state: DesktopVpnState) => void) => {
      listener = callback;
      return unsubscribe;
    },
  };
  window.desktopBridge = bridge as DesktopBridge;
  using _cleanup = {
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
    },
  };
  await using screen = await render(<LocalVpnSettings />);
  await expect.element(screen.getByRole("button", { name: "Check", exact: true })).toBeVisible();
  expect(refresh).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Check", exact: true }));
  await expect.element(screen.getByText("Existing workstation", { exact: true })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Connect", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ profileName: "Atlas", action: "connect" });
  await expect.element(screen.getByText("Connected", { exact: true })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Disconnect", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ profileName: "Atlas", action: "disconnect" });
  let finishConnect: ((value: DesktopVpnState) => void) | undefined;
  control.mockImplementationOnce(
    () =>
      new Promise<DesktopVpnState>((resolve) => {
        finishConnect = resolve;
        state = {
          ...state,
          operation: { profileName: "Atlas", action: "connect", phase: "running" },
          profiles: [
            { name: "Atlas", state: "connecting" },
            { name: "Orbit", state: "disconnected" },
          ],
        };
        listener?.(state);
      }),
  );
  await userEvent.click(screen.getByRole("button", { name: "Connect", exact: true }));
  await expect
    .element(screen.getByRole("button", { name: "Disconnect", exact: true }))
    .toBeEnabled();
  control.mockImplementationOnce(async () => {
    state = {
      ...state,
      operation: null,
      profiles: state.profiles.map((profile) => ({ ...profile, state: "disconnected" })),
    };
    listener?.(state);
    finishConnect?.(state);
    return state;
  });
  await userEvent.click(screen.getByRole("button", { name: "Disconnect", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ profileName: "Atlas", action: "disconnect" });
  await expect.element(screen.getByRole("button", { name: "Connect", exact: true })).toBeEnabled();
  await userEvent.click(screen.getByRole("combobox", { name: "VPN for Existing workstation" }));
  await userEvent.click(page.getByRole("option", { name: "Orbit", exact: true }));
  expect(fixture.writes).toHaveBeenLastCalledWith({
    localVpnEnvironmentBindings: [{ environmentId: "vpn-test", profileName: "Orbit" }],
  });
  expect(control).toHaveBeenCalledTimes(4);
  await act(async () =>
    listener?.({ ...state, profiles: [{ name: "Orbit", state: "connected" }] }),
  );
  await expect
    .element(screen.getByRole("button", { name: "Disconnect", exact: true }))
    .toBeVisible();
  await screen.unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});
