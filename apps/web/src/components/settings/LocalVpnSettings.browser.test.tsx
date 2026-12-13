import type { DesktopBridge } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import "~/index.css";
import { LocalVpnSettings } from "./LocalVpnSettings";

vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useClientSettings: (select: (settings: { localVpnIntegrationEnabled: boolean }) => unknown) =>
    select({ localVpnIntegrationEnabled: true }),
}));

it("checks only on request and keeps VPN management with the local client", async () => {
  const previous = window.desktopBridge;
  const refresh = vi.fn(async () => ({
    status: "available" as const,
    profiles: [
      { name: "Atlas", state: "connected" as const },
      { name: "Orbit", state: "connected" as const },
    ],
    checkedAt: "2026-12-13T12:00:00Z",
  }));
  const open = vi.fn(async () => {});
  window.desktopBridge = {
    getVpnState: async () => ({ status: "unchecked", profiles: [], checkedAt: null }),
    refreshVpnState: refresh,
    openVpnClient: open,
  } as unknown as DesktopBridge;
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
  await expect.element(screen.getByText("Atlas", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Orbit", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByText(/Multiple connections do not isolate routes or DNS/))
    .toBeVisible();
  expect(refresh).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole("button", { name: "Open Tunnelblick" }));
  expect(open).toHaveBeenCalledTimes(1);
});
