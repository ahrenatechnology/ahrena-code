import { EnvironmentId, type DesktopBridge, type DesktopSsmState } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render, act } from "../../../test/render";
import "~/index.css";
import { AwsSsmSettings } from "./AwsSsmSettings";

it("requires explicit discovery and a server port, then hands the verified identity to existing pairing", async () => {
  const previous = window.desktopBridge;
  let state: DesktopSsmState = {
    phase: "idle",
    context: null,
    nodes: [],
    truncated: false,
    tunnel: null,
    problem: null,
  };
  let listener: ((state: DesktopSsmState) => void) | undefined;
  const control = vi.fn(async (action) => {
    state =
      action.action === "discover"
        ? {
            ...state,
            phase: "available",
            context: action.context,
            nodes: [{ id: "i-0123456789abcdef0", status: "Online", platform: "Linux" }],
          }
        : action.action === "connect"
          ? { ...state, phase: "connecting" }
          : { ...state, phase: "available", tunnel: null, problem: "stopped" };
    listener?.(state);
    return state;
  });
  const unsubscribe = vi.fn();
  window.desktopBridge = {
    getSsmState: async () => state,
    controlSsm: control,
    onSsmState: (callback: (state: DesktopSsmState) => void) => {
      listener = callback;
      return unsubscribe;
    },
  } as unknown as DesktopBridge;
  using _cleanup = {
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
    },
  };
  const pair = vi.fn();
  await using screen = await render(
    <AwsSsmSettings
      profiles={[{ name: "atlas", state: "ready", accountId: "111111111111" }]}
      onPair={pair}
    />,
  );
  expect(control).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("combobox", { name: "AWS profile" }));
  await userEvent.click(screen.getByRole("option", { name: "atlas", exact: true }));
  await userEvent.fill(screen.getByRole("textbox", { name: "AWS region" }), "us-east-1");
  await userEvent.click(screen.getByRole("button", { name: "Find machines", exact: true }));
  expect(control).toHaveBeenLastCalledWith({
    action: "discover",
    context: { profileName: "atlas", accountId: "111111111111", region: "us-east-1" },
  });
  await expect
    .element(screen.getByRole("button", { name: "Open tunnel", exact: true }))
    .toBeDisabled();
  await userEvent.fill(screen.getByRole("textbox", { name: "Code server port" }), "3773");
  await userEvent.click(screen.getByRole("button", { name: "Open tunnel", exact: true }));
  expect(pair).not.toHaveBeenCalled();
  await expect
    .element(screen.getByRole("button", { name: "Disconnect", exact: true }))
    .toBeVisible();
  const tunnel = {
    instanceId: "i-0123456789abcdef0",
    httpBaseUrl: "http://127.0.0.1:41773",
    environmentId: EnvironmentId.make("fixture-env"),
    label: "Atlas",
  };
  await act(async () => listener?.({ ...state, phase: "ready", tunnel }));
  await userEvent.click(screen.getByRole("button", { name: "Pair environment", exact: true }));
  expect(pair).toHaveBeenLastCalledWith({
    environmentId: tunnel.environmentId,
    label: "Atlas",
    host: tunnel.httpBaseUrl,
  });
  await userEvent.click(screen.getByRole("button", { name: "Disconnect", exact: true }));
  expect(control).toHaveBeenLastCalledWith({ action: "disconnect" });
});
