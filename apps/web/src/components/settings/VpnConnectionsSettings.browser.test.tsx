import {
  DEFAULT_CLIENT_SETTINGS,
  DesktopVpnProfileId,
  type DesktopBridge,
  type DesktopVpnProfileEntry,
  type DesktopVpnState,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { VpnConnectionsSettings } from "./VpnConnectionsSettings";

const entry = (
  id: string,
  name: string,
  connection: DesktopVpnProfileEntry["connection"],
): DesktopVpnProfileEntry => ({
  id: DesktopVpnProfileId.make(id),
  name,
  fileName: `${name}.ovpn`,
  importedAt: "2026-12-13T12:00:00Z",
  federated: false,
  needsCredentials: false,
  credentials: "ask",
  credentialsStored: false,
  connection,
});

const stateWith = (profiles: DesktopVpnState["profiles"]): DesktopVpnState => ({
  status: "ready",
  helper: "approved",
  profiles,
  importRefusal: null,
  problem: null,
  environments: [],
  bindings: [],
});

function installBridge(bridge: Partial<DesktopBridge>) {
  const previous = window.desktopBridge;
  window.desktopBridge = bridge as DesktopBridge;
  return {
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
    },
  };
}

it("renders nothing and asks the desktop for nothing while Labs is at its default", async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  const getVpnState = vi.fn(() => new Promise<DesktopVpnState>(() => {}));
  using _bridge = installBridge({ getVpnState, onVpnState: vi.fn() });
  await using screen = await render(<VpnConnectionsSettings />);
  expect(screen.container.textContent).toBe("");
  expect(getVpnState).not.toHaveBeenCalled();
});

it("follows tray pushes and unsubscribes when unmounted", async () => {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    localVpnIntegrationEnabled: true,
  });
  let listener: ((state: DesktopVpnState) => void) | undefined;
  const unsubscribe = vi.fn();
  const controlVpn = vi.fn();
  const profiles = [
    entry("atlas", "Atlas", { phase: "disconnected" }),
    entry("orbit", "Orbit", { phase: "disconnected" }),
  ];
  using _bridge = installBridge({
    getVpnState: async () => stateWith(profiles),
    controlVpn,
    onVpnState: (callback) => {
      listener = callback;
      return unsubscribe;
    },
  });
  await using screen = await render(<VpnConnectionsSettings />, { locale: "pt-BR" });
  await expect.element(screen.getByText("Desconectado", { exact: true }).first()).toBeVisible();
  expect(controlVpn).not.toHaveBeenCalled();
  await act(async () =>
    listener?.(
      stateWith([
        entry("atlas", "Atlas", { phase: "reconnecting", since: "2026-12-13T12:02:00Z" }),
        entry("orbit", "Orbit", { phase: "disconnected" }),
      ]),
    ),
  );
  await expect.element(screen.getByText("Reconectando", { exact: true })).toBeVisible();
  await screen.unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});
