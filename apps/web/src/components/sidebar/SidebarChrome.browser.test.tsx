import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";

const state = vi.hoisted(() => ({ workflowIds: [] as string[] }));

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
  it("shows Workflows after Usage and opens /workflows when an environment has workflows on", async () => {
    using _setup = setup({ workflowIds: ["remote"] });
    await page.viewport(900, 600);
    await using screen = await renderFooter();

    const workflows = screen.getByRole("button", { name: "Workflows" });
    await expect.element(workflows).toBeVisible();
    const usage = screen.getByRole("button", { name: "Usage" });
    expect(
      usage.element().compareDocumentPosition(workflows.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    await userEvent.click(workflows);
    expect(screen.router?.state.location.pathname).toBe("/workflows");
  });

  it("is absent when no environment has workflows on", async () => {
    using _setup = setup({ workflowIds: [] });
    await page.viewport(900, 600);
    await using screen = await renderFooter();

    await expect.element(screen.getByRole("button", { name: "Usage" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Workflows" })).not.toBeInTheDocument();
  });

  it("is absent when the person hid it in the sidebar navigation entries", async () => {
    using _setup = setup({ workflowIds: ["remote"], hidden: ["workflows"] });
    await page.viewport(900, 600);
    await using screen = await renderFooter();

    await expect.element(screen.getByRole("button", { name: "Usage" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Workflows" })).not.toBeInTheDocument();
  });
});
