import { EnvironmentId, type ClientSettings, type DesktopBridge } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";

const state = vi.hoisted(() => ({ workflowIds: [] as string[], localVpnEnabled: false }));

vi.mock(import("../../hooks/useSettings"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useClientSettings: ((select?: (settings: ClientSettings) => unknown) =>
      actual.useClientSettings((settings) => {
        const patched = { ...settings, localVpnIntegrationEnabled: state.localVpnEnabled };
        return select ? select(patched) : patched;
      })) as typeof actual.useClientSettings,
  };
});

vi.mock(import("../workflows/useWorkflowEnvironmentIds"), async (original) => ({
  ...(await original()),
  useWorkflowEnvironmentIds: () => state.workflowIds.map((id) => EnvironmentId.make(id)),
}));

const HIDDEN_ENTRIES_KEY = "t3code.hiddenNavigationEntries";

function setup({
  workflowIds,
  hidden = [],
}: {
  workflowIds: string[];
  hidden?: string[];
}): Disposable {
  state.workflowIds = workflowIds;
  localStorage.setItem(HIDDEN_ENTRIES_KEY, JSON.stringify(hidden));
  return {
    [Symbol.dispose]() {
      localStorage.removeItem(HIDDEN_ENTRIES_KEY);
    },
  };
}

function renderFooter() {
  return render(
    <SidebarProvider>
      <SidebarChromeFooter />
    </SidebarProvider>,
  );
}

describe("SidebarChromeFooter Workflows entry", () => {
  it("AC-4: shows Workflows and opens /workflows when an environment has workflows on", async () => {
    using _setup = setup({ workflowIds: ["remote"] });
    await page.viewport(900, 600);
    await using screen = await renderFooter();

    const workflows = screen.getByRole("button", { name: "Workflows" });
    await expect.element(workflows).toBeVisible();

    await userEvent.click(workflows);
    expect(screen.router?.state.location.pathname).toBe("/workflows");
  });

  it("AC-5: is absent when no environment has workflows on", async () => {
    using _setup = setup({ workflowIds: [] });
    await page.viewport(900, 600);
    await using screen = await renderFooter();

    await expect.element(screen.getByRole("button", { name: "Usage" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Workflows" })).not.toBeInTheDocument();
  });

  it("AC-4: is absent when the person hid it in the sidebar navigation entries", async () => {
    using _setup = setup({ workflowIds: ["remote"], hidden: ["workflows"] });
    await page.viewport(900, 600);
    await using screen = await renderFooter();

    await expect.element(screen.getByRole("button", { name: "Usage" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Workflows" })).not.toBeInTheDocument();
  });
});

describe("SidebarChromeFooter Connections entry", () => {
  function setupVpn({
    enabled,
    bridge,
  }: {
    enabled: boolean;
    bridge: Partial<DesktopBridge> | undefined;
  }): Disposable {
    using _base = setup({ workflowIds: [] });
    state.localVpnEnabled = enabled;
    const previous = window.desktopBridge;
    if (bridge) window.desktopBridge = bridge as DesktopBridge;
    else delete window.desktopBridge;
    return {
      [Symbol.dispose]() {
        state.localVpnEnabled = false;
        if (previous) window.desktopBridge = previous;
        else delete window.desktopBridge;
      },
    };
  }

  it("is absent with the default settings, even when the desktop bridge exposes the VPN state", async () => {
    using _setup = setupVpn({ enabled: false, bridge: { getVpnState: vi.fn() } });
    await page.viewport(900, 600);
    await using screen = await renderFooter();

    await expect.element(screen.getByRole("button", { name: "Usage" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Connections" }))
      .not.toBeInTheDocument();
  });

  it("is shown when the local VPN flag is on and the desktop bridge exposes the VPN state", async () => {
    using _setup = setupVpn({ enabled: true, bridge: { getVpnState: vi.fn() } });
    await page.viewport(900, 600);
    await using screen = await renderFooter();

    await expect.element(screen.getByRole("button", { name: "Connections" })).toBeVisible();
  });

  it("is absent without a desktop bridge, even when the local VPN flag is on", async () => {
    using _setup = setupVpn({ enabled: true, bridge: undefined });
    await page.viewport(900, 600);
    await using screen = await renderFooter();

    await expect.element(screen.getByRole("button", { name: "Usage" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Connections" }))
      .not.toBeInTheDocument();
  });
});
