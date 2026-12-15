import "../index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  ATHENA_FRAMEWORK_AGENT,
  DEFAULT_FRAMEWORK_AGENT,
  FRAMEWORK_REVISION,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests, updateClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it.each([true, false])(
  "combines filters and restores chats with Labs off, groups=%s",
  async (groups) => {
    const history = threadWithHistory("auto-filter", 2);
    const first = {
      ...history,
      title: "Coordinator delivery",
      agentSelection: DEFAULT_FRAMEWORK_AGENT,
      autoState: {
        coordinatorAgent: ATHENA_FRAMEWORK_AGENT,
        activeAgent: {
          id: "ahrena-engineering-frontend:aglaia" as const,
          revision: FRAMEWORK_REVISION,
        },
        sourceMessageId: history.runs[0]!.userMessageId,
        handoffs: 2,
      },
    } as const;
    const second = {
      ...threadWithHistory("aws-filter", 2),
      title: "AWS architecture",
      pinnedAt: "2026-01-01T00:00:00.000Z",
      agentSelection: { id: "ahrena-engineering-aws:atlas" as const, revision: FRAMEWORK_REVISION },
    } as const;
    using _env = installFakeEnvironment([first, second], {
      acceptCommands: true,
      providers: [CODEX_PROVIDER],
    });
    const settings = {
      ...DEFAULT_CLIENT_SETTINGS,
      agentFiltersEnabled: true,
      sidebarChatGroupsEnabled: groups,
      sidebarChatGroups: [
        {
          id: "cloud",
          name: "Infrastructure",
          collapsed: false,
          threadKeys: [`${ENVIRONMENT_ID}:${second.id}`],
        },
      ],
      sidebarPinnedGroupIds: ["cloud"],
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    };
    __setClientSettingsForTests(settings);
    await page.viewport(1440, 960);
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await expect.element(page.getByRole("button", { name: "Open agent shelf" })).toBeVisible();
    const filters = page.getByRole("button", { name: "Filters", exact: true });
    await expect.element(filters).toBeVisible();
    await expect.element(filters).toHaveAttribute("aria-expanded", "false");
    const search = page.getByRole("combobox", { name: "Search threads" });
    const sidebar = search.element().closest<HTMLElement>('[data-slot="sidebar-wrapper"]')!;
    sidebar.style.setProperty("--sidebar-width", "208px");
    const searchRect = search.element().getBoundingClientRect();
    const filterRect = filters.element().getBoundingClientRect();
    expect(filterRect.left).toBeGreaterThanOrEqual(searchRect.right);
    expect(filterRect.top).toBeLessThan(searchRect.bottom);
    await userEvent.click(filters);
    await userEvent.click(page.getByRole("button", { name: "Type Any" }));
    await userEvent.click(page.getByRole("checkbox", { name: "Coordinator", exact: true }));
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("button", { name: "Filters 1" })).toBeVisible();
    await vi.waitFor(() => {
      const rows = [...document.querySelectorAll('[data-testid="sidebar-row-card"]')];
      expect(rows.some((row) => row.textContent?.includes("Coordinator delivery"))).toBe(true);
      expect(rows.some((row) => row.textContent?.includes("AWS architecture"))).toBe(false);
    });
    if (groups) {
      await expect.element(page.getByRole("button", { name: /^Infrastructure/ })).toBeVisible();
      await expect.element(page.getByRole("button", { name: /^Ungrouped/ })).toBeVisible();
      await userEvent.type(page.getByRole("combobox", { name: "Search threads" }), "Coordinator");
      await vi.waitFor(() =>
        expect(document.querySelectorAll('[data-testid="sidebar-row-card"]')).toHaveLength(1),
      );
      await expect.element(page.getByRole("button", { name: /^Infrastructure/ })).toBeVisible();
      const tabs = page.getByRole("toolbar", { name: "Thread status" }).element();
      expect(tabs.scrollWidth).toBeLessThanOrEqual(tabs.clientWidth + 1);
      const attention = page.getByRole("button", { name: /^Attention/ });
      await userEvent.click(attention);
      await userEvent.keyboard("{ArrowRight}");
      await expect.element(page.getByRole("button", { name: /^Working/ })).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() =>
        expect(document.querySelectorAll('[data-testid="sidebar-row-card"]')).toHaveLength(0),
      );
      await userEvent.keyboard("{ArrowRight}");
      await expect.element(page.getByRole("button", { name: /^Idle/ })).toHaveFocus();
      await userEvent.keyboard("{Tab}");
      await expect.element(page.getByRole("button", { name: "More status filters" })).toHaveFocus();
      await userEvent.click(page.getByRole("button", { name: /^Working/ }));
      await vi.waitFor(() =>
        expect(document.querySelectorAll('[data-testid="sidebar-row-card"]')).toHaveLength(1),
      );
      await userEvent.clear(page.getByRole("combobox", { name: "Search threads" }));
    }
    await userEvent.click(page.getByRole("button", { name: "Filters 1" }));
    await userEvent.click(page.getByRole("button", { name: "Specialty Any" }));
    await userEvent.click(page.getByRole("checkbox", { name: "AWS", exact: true }));
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[data-testid="sidebar-row-card"]')).toHaveLength(0),
    );
    await userEvent.keyboard("{Escape}");
    const active = page.getByRole("button", { name: "Filters 2" });
    if (groups) await userEvent.click(page.getByRole("button", { name: /^Working/ }));
    await userEvent.click(active);
    await expect.element(page.getByRole("button", { name: "Type Coordinator" })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Specialty AWS" })).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Clear filters" }));
    await userEvent.keyboard("{Escape}");
    await expect.element(filters).toBeVisible();
    if (groups) {
      await expect
        .element(page.getByRole("button", { name: /^Working/ }))
        .toHaveAttribute("aria-pressed", "true");
      await userEvent.click(page.getByRole("button", { name: /^Working/ }));
    }
    await userEvent.click(filters);
    await userEvent.click(page.getByRole("button", { name: "Agent Any" }));
    await userEvent.click(page.getByRole("checkbox", { name: "Atlas", exact: true }));
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[data-testid="sidebar-row-card"]')).toHaveLength(1),
    );
    await updateClientSettings({ agentFiltersEnabled: false });
    await vi.waitFor(() =>
      expect(document.querySelectorAll('[data-testid="sidebar-row-card"]')).toHaveLength(2),
    );
    await expect.element(page.getByRole("button", { name: /^Filters/ })).not.toBeInTheDocument();
  },
);

it("combines catalog facets with search without changing the selected agent", async () => {
  const first = {
    ...threadWithHistory("catalog-filter", 2),
    agentSelection: ATHENA_FRAMEWORK_AGENT,
  };
  using _env = installFakeEnvironment([first], {
    acceptCommands: true,
    providers: [CODEX_PROVIDER],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    agentFiltersEnabled: true,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1440, 960);
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${first.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await userEvent.click(page.getByRole("button", { name: "Open agent shelf" }));
  const dialog = page.getByRole("dialog");
  await userEvent.click(dialog.getByRole("button", { name: "Type", exact: true }));
  await userEvent.click(page.getByRole("checkbox", { name: "Executor", exact: true }));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(dialog.getByRole("button", { name: "Specialty", exact: true }));
  await userEvent.click(page.getByRole("checkbox", { name: "AWS", exact: true }));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(dialog.getByRole("button", { name: "Agent", exact: true }));
  await userEvent.click(page.getByRole("checkbox", { name: "Atlas", exact: true }));
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog.getByRole("button", { name: /Atlas/ })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: /Helios/ })).not.toBeInTheDocument();
  await userEvent.type(
    page.getByRole("textbox", { name: "Search agents or specialties" }),
    "janus",
  );
  await expect.element(page.getByText("No agents match these filters.")).toBeVisible();
  await userEvent.clear(page.getByRole("textbox", { name: "Search agents or specialties" }));
  await expect.element(dialog.getByRole("button", { name: /Atlas/ })).toBeVisible();
  expect(
    dispatchedCommands().filter((command) => command.type === "thread.metadata.update"),
  ).toHaveLength(0);
});
