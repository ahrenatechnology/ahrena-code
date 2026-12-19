import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsAction,
  type DesktopAwsSessionEntry,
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

const entry = (
  id: string,
  overrides: Partial<DesktopAwsSessionEntry> = {},
): DesktopAwsSessionEntry => ({
  id,
  setup: { startUrl: `https://${id}.awsapps.com/start`, region: "eu-west-1" },
  status: "signed-out",
  expiresAt: null,
  profiles: [],
  activeProfile: null,
  problem: null,
  ...overrides,
});

const base: DesktopAwsState = {
  status: "idle",
  sessions: [
    entry("barte", {
      status: "valid",
      expiresAt: "2100-01-01T00:00:00.000Z",
      profiles: [
        { name: "prod / Admin", accountId: "111111111111", roleName: "Admin" },
        { name: "dev / Admin", accountId: "222222222222", roleName: "Admin" },
      ],
    }),
    entry("ahrena", {
      status: "expired",
      expiresAt: "2000-01-01T00:00:00.000Z",
      profiles: [{ name: "ops / Admin", accountId: "333333333333", roleName: "Admin" }],
    }),
    entry("guardia-finance"),
  ],
  importable: [],
  flow: null,
  problem: null,
};

it("lists every session and drives one sign-in inline under its row", async () => {
  const previous = window.desktopBridge;
  let state: DesktopAwsState = base;
  let listener: ((value: DesktopAwsState) => void) | undefined;
  const control = vi.fn(async (action: DesktopAwsAction) => {
    if (action.action === "sign-in")
      state = {
        ...state,
        status: "signing-in",
        flow: {
          sessionId: action.sessionId,
          step: "device-code",
          deviceCode: { userCode: "ABCD-EFGH", verificationUri: "https://device.sso.example" },
          accounts: [],
          selectedAccountId: null,
          roles: [],
        },
      };
    else if (action.action === "cancel") state = { ...base };
    listener?.(state);
    return state;
  });
  const unsubscribe = vi.fn();
  const bridge: Partial<DesktopBridge> = {
    getAwsState: async () => state,
    refreshAwsState: async () => state,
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
  await expect.element(screen.getByText("barte", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("ahrena", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("guardia-finance", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("2 profiles", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("ops / Admin", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Valid", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Session expired", { exact: true })).toBeVisible();
  expect(control).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Sign in to session", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ action: "sign-in", sessionId: "guardia-finance" });
  await expect.element(screen.getByText("ABCD-EFGH", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Sign in to session again", exact: true }).first())
    .toBeDisabled();
  await userEvent.click(screen.getByRole("button", { name: "Cancel", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ action: "cancel", sessionId: "guardia-finance" });
  await act(async () => listener?.({ ...base, importable: [] }));
  await userEvent.click(screen.getByRole("button", { name: "Sign out", exact: true }).first());
  expect(control).toHaveBeenLastCalledWith({ action: "sign-out", sessionId: "barte" });
  await screen.unmount();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it("adds a session by name, start URL and region", async () => {
  const previous = window.desktopBridge;
  const control = vi.fn(async () => base);
  window.desktopBridge = {
    getAwsState: async () => base,
    refreshAwsState: async () => base,
    controlAws: control,
    onAwsState: () => () => {},
  } as unknown as DesktopBridge; // The panel reads only these four bridge members.
  using _cleanup = {
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
    },
  };
  await using screen = await render(<AwsCloudSettings />);
  await userEvent.click(screen.getByRole("button", { name: "Add session", exact: true }));
  await userEvent.fill(screen.getByLabelText("Session name"), "extra");
  await userEvent.fill(screen.getByLabelText("Start URL"), "https://extra.awsapps.com/start");
  await userEvent.fill(screen.getByLabelText("Region"), "us-east-1");
  await userEvent.click(screen.getByRole("button", { name: "Save", exact: true }));
  expect(control).toHaveBeenLastCalledWith({
    action: "add-session",
    sessionId: "extra",
    startUrl: "https://extra.awsapps.com/start",
    region: "us-east-1",
  });
});
