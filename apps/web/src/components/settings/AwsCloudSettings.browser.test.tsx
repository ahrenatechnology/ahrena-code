import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopBridge,
  type DesktopAwsState,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render, act } from "../../../test/render";
import "~/index.css";
import { AwsCloudSettings } from "./AwsCloudSettings";

vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({ ...DEFAULT_CLIENT_SETTINGS, cloudConnectionsEnabled: true }),
}));

it("lists profiles without signing in, exposes cancellation, and receives account state", async () => {
  const previous = window.desktopBridge;
  let state: DesktopAwsState = {
    status: "available",
    profiles: [{ name: "atlas", state: "unchecked", accountId: null }],
    activeProfile: null,
    problem: null,
  };
  let listener: ((value: DesktopAwsState) => void) | undefined;
  const refresh = vi.fn(async () => state);
  const control = vi.fn(async (action: { profileName: string; action: string }) => {
    state = {
      ...state,
      activeProfile: action.action === "cancel" ? null : "atlas",
      profiles: [
        {
          name: "atlas",
          state: action.action === "cancel" ? "cancelled" : "signing-in",
          accountId: null,
        },
      ],
    };
    listener?.(state);
    return state;
  });
  const unsubscribe = vi.fn();
  const bridge: Partial<DesktopBridge> = {
    getAwsState: async () => ({ ...state, status: "unchecked", profiles: [] }),
    refreshAwsState: refresh,
    controlAws: control,
    onAwsState: (callback: (value: DesktopAwsState) => void) => {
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
  await using screen = await render(<AwsCloudSettings />);
  await expect
    .element(screen.getByRole("button", { name: "Check profiles", exact: true }))
    .toBeVisible();
  expect(refresh).not.toHaveBeenCalled();
  expect(control).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Check profiles", exact: true }));
  await expect.element(screen.getByText("atlas", { exact: true })).toBeVisible();
  expect(control).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Sign in", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ profileName: "atlas", action: "sign-in" });
  await expect
    .element(screen.getByText("Complete sign-in in your browser", { exact: true }))
    .toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Cancel", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ profileName: "atlas", action: "cancel" });
  await userEvent.click(screen.getByRole("button", { name: "Check session", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ profileName: "atlas", action: "verify" });
  await act(async () =>
    listener?.({
      ...state,
      activeProfile: null,
      profiles: [{ name: "atlas", state: "ready", accountId: "111111111111" }],
    }),
  );
  await expect
    .element(screen.getByText("Account verified at last check · 111111111111", { exact: true }))
    .toBeVisible();
  await screen.unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});
