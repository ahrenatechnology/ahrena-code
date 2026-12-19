import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsAction,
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

const base: DesktopAwsState = {
  status: "signed-out",
  setup: { startUrl: "https://corp.awsapps.com/start", region: "eu-west-1" },
  importable: [],
  deviceCode: null,
  accounts: [],
  selectedAccountId: null,
  roles: [],
  session: null,
  problem: null,
};

it("signs in, shows the device code, cancels, and receives the account session", async () => {
  const previous = window.desktopBridge;
  let state: DesktopAwsState = base;
  let listener: ((value: DesktopAwsState) => void) | undefined;
  const refresh = vi.fn(async () => state);
  const control = vi.fn(async (action: DesktopAwsAction) => {
    state =
      action.action === "sign-in"
        ? {
            ...state,
            status: "signing-in",
            deviceCode: { userCode: "ABCD-EFGH", verificationUri: "https://device.sso.example" },
          }
        : { ...state, status: "signed-out", deviceCode: null, problem: "cancelled" };
    listener?.(state);
    return state;
  });
  const unsubscribe = vi.fn();
  const bridge: Partial<DesktopBridge> = {
    getAwsState: async () => state,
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
  await expect.element(screen.getByRole("button", { name: "Sign in", exact: true })).toBeVisible();
  expect(control).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Sign in", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ action: "sign-in" });
  await expect.element(screen.getByText("ABCD-EFGH", { exact: true })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Cancel", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ action: "cancel" });
  await act(async () =>
    listener?.({
      ...base,
      status: "ready",
      session: {
        accountId: "111111111111",
        roleName: "Admin",
        expiresAt: "2100-01-01T00:00:00.000Z",
      },
    }),
  );
  await expect.element(screen.getByText("111111111111 · Admin", { exact: true })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Sign out", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ action: "sign-out" });
  await screen.unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});
