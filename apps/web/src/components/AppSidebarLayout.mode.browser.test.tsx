import "~/index.css";

import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { RegistryProvider } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  compileResolvedKeybindingsConfig,
  DEFAULT_KEYBINDINGS,
  DEFAULT_RESOLVED_KEYBINDINGS,
} from "@t3tools/shared/keybindings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  ensureClientSettingsHydrated,
  getClientSettings,
} from "../hooks/useSettings";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import {
  readEnvironmentServerConfigLoaded,
  readThreadShell,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
} from "../state/entities";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import * as atomCommands from "../state/use-atom-command";
import { Route as plannerSectionRoute } from "../routes/_chat.planner.$section";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { makeThreadFixture } from "../test-fixtures";
import type { Project } from "../types";
import { AppSidebarLayout } from "./AppSidebarLayout";
import { KeybindingsSettingsPanel } from "./settings/KeybindingsSettings";
import { useSettingsScope } from "./settings/SettingsScopeContext";

vi.mock("../state/entities", { spy: true });
vi.mock("../state/environments", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("../state/session", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../state/use-atom-command", { spy: true });
vi.mock("../localApi", { spy: true });
vi.mock("../state/terminalSessions", { spy: true });
vi.mock("./settings/SettingsScopeContext", { spy: true });
vi.mock(import("../state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  return {
    ...(await original()),
    primaryServerKeybindingsAtom: Atom.make(DEFAULT_RESOLVED_KEYBINDINGS),
  };
});
vi.mock("../commandPaletteBus", () => ({
  openCommandPalette: vi.fn(),
  isCommandPaletteOpen: () => false,
}));
vi.mock("./sidebar/SidebarChrome", async (original) => ({
  ...(await original<typeof import("./sidebar/SidebarChrome")>()),
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const PLANNER_SECTIONS = [
  { id: "initiatives", name: "Iniciativas" },
  { id: "pipeline", name: "Pipeline" },
  { id: "roadmap", name: "Roadmap" },
  { id: "brain", name: "Brain" },
  { id: "agents", name: "Agentes" },
  { id: "canvas", name: "Canvas" },
  { id: "agent-chat", name: "Conversa com agentes" },
] as const;

const PROJECT: Project = {
  id: ProjectId.make("web"),
  environmentId: EnvironmentId.make("local"),
  title: "web",
  workspaceRoot: "/projects/web",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};
const THREADS = [0, 1, 2].map((index) =>
  makeThreadFixture({
    environmentId: PROJECT.environmentId,
    id: ThreadId.make(`thread-${index}`),
    projectId: PROJECT.id,
    title: `Thread ${index}`,
  }),
);
const SELECTED_THREAD_PATH = "/local/thread-1";

function mockShellData(stack: DisposableStack) {
  const previousSettings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previousSettings));
  __setClientSettingsForTests({ ...previousSettings, sidebarChatGroupsEnabled: false });
  vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
  vi.mocked(useProjects).mockReturnValue([PROJECT]);
  vi.mocked(useQuietThreadShells).mockReturnValue(THREADS);
  vi.mocked(useThreadRouteTarget).mockReset();
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        PROJECT.environmentId,
        // The sidebar reads only `environment.capabilities`; the full server config is not built here.
        { environment: { capabilities: {} } } as unknown as EnvironmentServerConfig,
      ],
    ]),
  );
  vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
  vi.mocked(useOrchestrationCommand).mockReturnValue(vi.fn());
  vi.mocked(readThreadShell).mockImplementation(
    (ref) => THREADS.find((thread) => thread.id === ref.threadId) ?? null,
  );
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null,
    activeThread: null,
    defaultProjectRef: { environmentId: PROJECT.environmentId, projectId: PROJECT.id },
    defaultProjectFallbackReady: true,
    handleNewThread: vi.fn().mockResolvedValue(null),
    routeDraftId: null,
    routeThreadRef: null,
  });
  stack.defer(() => {
    vi.mocked(useNowMinute).mockReset();
    vi.mocked(useProjects).mockReset();
    vi.mocked(useQuietThreadShells).mockReset();
    vi.mocked(useServerConfigs).mockReset();
    vi.mocked(readEnvironmentServerConfigLoaded).mockReset();
    vi.mocked(useOrchestrationCommand).mockReset();
    vi.mocked(readThreadShell).mockReset();
    vi.mocked(useHandleNewThread).mockReset();
  });
}

function emptyStorage(stack: DisposableStack) {
  window.localStorage.clear();
  stack.defer(() => window.localStorage.clear());
}

const CLIENT_SETTINGS_STORAGE_KEY = "t3code:client-settings:v1";

// The mode lives in ClientSettings.sidebarMode, so the persisted entry is the one to read and write.
function readPersistedClientSettings(): Record<string, unknown> | null {
  const raw = window.localStorage.getItem(CLIENT_SETTINGS_STORAGE_KEY);
  return raw === null ? null : (JSON.parse(raw) as Record<string, unknown>);
}

function writePersistedClientSettings(entry: Record<string, unknown>) {
  window.localStorage.setItem(CLIENT_SETTINGS_STORAGE_KEY, JSON.stringify(entry));
}

/**
 * A real reload: the in-memory settings are dropped and read back from storage, then the
 * harness reapplies what it needs on top of what was restored.
 */
async function reloadClientSettings() {
  __resetClientSettingsPersistenceForTests();
  await ensureClientSettingsHydrated();
  const restored = getClientSettings();
  __setClientSettingsForTests({ ...restored, sidebarChatGroupsEnabled: false });
  return restored;
}

interface MountOptions {
  readonly path?: string;
  readonly locale?: string;
  readonly width?: number;
}

async function mountApp({ path = "/", locale = "pt-BR", width = 1280 }: MountOptions = {}) {
  await using stack = new AsyncDisposableStack();
  const previousViewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, 800);
  stack.defer(() => page.viewport(previousViewport.width, previousViewport.height));

  const root = createRootRoute({
    component: () => (
      <AppSidebarLayout>
        <div data-testid="main-area" className="flex min-w-0 flex-1 flex-col">
          <Outlet />
        </div>
      </AppSidebarLayout>
    ),
  });
  const chat = createRoute({ getParentRoute: () => root, id: "/_chat" });
  const routes = [
    createRoute({ getParentRoute: () => chat, path: "/" }),
    createRoute({
      getParentRoute: () => chat,
      path: "/$environmentId/$threadId",
      component: () => <textarea aria-label="Composer" />,
    }),
    plannerSectionRoute.update({
      id: "/planner/$section",
      path: "/planner/$section",
      getParentRoute: () => chat,
    } as never),
  ];
  const router = createRouter({
    routeTree: root.addChildren([chat.addChildren(routes)]),
    history: createMemoryHistory({ initialEntries: [path] }),
    disableGlobalCatchBoundary: true,
  });
  // router: false because the sidebar needs real route params, so this test owns the router.
  const screen = stack.use(
    await render(<RouterProvider router={router} />, { router: false, locale }),
  );
  await expect.element(screen.getByTestId("main-area")).toBeInTheDocument();
  const moved = stack.move();
  return { screen, router, [Symbol.asyncDispose]: () => moved.disposeAsync() };
}

const modeOption = (name: "Builder" | "Planner") => page.getByRole("button", { name, exact: true });
const sectionLink = (name: string) => page.getByRole("link", { name, exact: true });

async function expectMode(selected: "Builder" | "Planner") {
  const other = selected === "Builder" ? "Planner" : "Builder";
  await expect.element(modeOption(selected)).toHaveAttribute("aria-pressed", "true");
  await expect.element(modeOption(other)).toHaveAttribute("aria-pressed", "false");
}

// The placeholder for one section; the name keeps a read from landing on the previous route's region.
async function emptyRegion(area: Element, name: string) {
  const region = await vi.waitFor(() => {
    const found = area.querySelector<HTMLElement>('[data-slot="empty"]');
    expect(found?.textContent, "the placeholder uses the empty-state style").toContain(name);
    return found!;
  });
  return page.elementLocator(region);
}

function appSidebar(container: HTMLElement) {
  const sidebar = container.querySelector<HTMLElement>("[data-app-sidebar]");
  if (!sidebar) throw new Error("The app sidebar is not mounted");
  return sidebar;
}

function chordKeys(key: string) {
  const parts = key.split("+");
  const main = parts.pop()!;
  const modifiers = parts.map((part) => {
    if (part === "mod" || part === "ctrl") return "Control";
    if (part === "shift") return "Shift";
    if (part === "alt") return "Alt";
    return "Meta";
  });
  return `${modifiers.map((modifier) => `{${modifier}>}`).join("")}${main}${modifiers
    .toReversed()
    .map((modifier) => `{/${modifier}}`)
    .join("")}`;
}

function defaultToggleChord() {
  const rule = DEFAULT_KEYBINDINGS.find(
    (candidate) => String(candidate.command) === "sidebarMode.toggle",
  );
  expect(rule, "sidebarMode.toggle has no default keybinding").toBeDefined();
  return chordKeys(rule!.key);
}

describe("#103 sidebar mode switch between Builder mode and Planner mode", () => {
  it("AC-1: the top of the sidebar shows a Builder and Planner switch with the current mode selected", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);

    {
      await using app = await mountApp({ path: SELECTED_THREAD_PATH });
      await expectMode("Builder");
      const sidebar = appSidebar(app.screen.container);
      expect(sidebar.querySelector("button[aria-pressed]")?.textContent?.trim()).toBe("Builder");
    }

    await using narrow = await mountApp({ path: SELECTED_THREAD_PATH, width: 375, locale: "en" });
    await expect.element(modeOption("Builder")).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Toggle main sidebar" }).click();
    await expect.element(modeOption("Builder")).toBeVisible();
    await expectMode("Builder");
    expect(narrow.router.state.location.pathname).toBe(SELECTED_THREAD_PATH);
  });

  it("AC-2: Planner hides the thread list and lists the seven sections in order", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    await using app = await mountApp({ path: SELECTED_THREAD_PATH });
    await expect.element(app.screen.getByText("Thread 0").first()).toBeVisible();

    await modeOption("Planner").click();

    await expectMode("Planner");
    await expect.element(app.screen.getByText("Thread 0")).not.toBeInTheDocument();
    const names = PLANNER_SECTIONS.map((section) => section.name);
    await expect.element(sectionLink(names[0]!)).toBeVisible();
    const listed = [...appSidebar(app.screen.container).querySelectorAll("a")]
      .map((link) => link.textContent?.trim() ?? "")
      .filter((text) => names.includes(text as (typeof names)[number]));
    expect(listed).toEqual(names);
  });

  it("AC-3: back in Builder the same threads return with the same thread selected", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    await using app = await mountApp({ path: SELECTED_THREAD_PATH });
    const selectedRow = () =>
      page.elementLocator(
        appSidebar(app.screen.container).querySelector('[data-sidebar-row$="thread-1"]')!,
      );
    await expect.element(selectedRow()).toHaveAttribute("aria-current", "page");

    await modeOption("Planner").click();
    await expectMode("Planner");
    await modeOption("Builder").click();

    await expectMode("Builder");
    for (const title of ["Thread 0", "Thread 1", "Thread 2"]) {
      await expect.element(app.screen.getByText(title).first()).toBeVisible();
    }
    await expect.element(selectedRow()).toHaveAttribute("aria-current", "page");
    expect(app.router.state.location.pathname).toBe(SELECTED_THREAD_PATH);
  });

  it("AC-4: each Planner section opens an Em breve placeholder in the empty-state style, with no error", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    await using app = await mountApp({ path: SELECTED_THREAD_PATH });
    await modeOption("Planner").click();

    for (const section of PLANNER_SECTIONS) {
      await sectionLink(section.name).click();
      await vi.waitFor(() =>
        expect(app.router.state.location.pathname).toBe(`/planner/${section.id}`),
      );
      const main = app.screen.getByTestId("main-area");
      const placeholder = await emptyRegion(main.element(), section.name);
      await expect.element(placeholder).toBeVisible();
      await expect.element(placeholder.getByText(section.name, { exact: true })).toBeVisible();
      await expect.element(placeholder.getByText("Em breve", { exact: true })).toBeVisible();
      const area = main.element();
      expect(
        area.querySelector('[data-slot="empty-description"]')?.textContent?.trim(),
        `${section.id}: one line on what the section will do`,
      ).toMatch(/\S/);
      expect(area.querySelector('[role="alert"]'), `${section.id}: no error`).toBeNull();
    }

    app.router.history.push("/planner/unknown");
    await expect
      .element(
        (await emptyRegion(app.screen.getByTestId("main-area").element(), "Iniciativas")).getByText(
          "Em breve",
          {
            exact: true,
          },
        ),
      )
      .toBeVisible();
  });

  it("AC-5: after a reload the app opens in the last mode used", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    {
      await using first = await mountApp();
      await modeOption("Planner").click();
      await expectMode("Planner");
      expect(readPersistedClientSettings()?.sidebarMode, "the mode is persisted").toBe("planner");
      expect(first.router.state.location.pathname).toBe("/");
    }

    await reloadClientSettings();
    await using reloaded = await mountApp();
    await expectMode("Planner");
    await expect.element(reloaded.screen.getByText("Thread 0")).not.toBeInTheDocument();
  });

  it("AC-6: no saved mode, or one the app does not recognise, opens in Builder", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    // No saved mode: the persisted entry holds other client settings but no sidebarMode field.
    writePersistedClientSettings({ sidebarChatGroupsEnabled: false });
    await reloadClientSettings();
    {
      await using _none = await mountApp();
      await expectMode("Builder");
      await modeOption("Planner").click();
      await expectMode("Planner");
    }

    // A value the app does not recognise, next to a setting that must survive the decode.
    writePersistedClientSettings({
      ...readPersistedClientSettings(),
      sidebarChatGroupsEnabled: false,
      sidebarMode: "bogus",
    });
    const restored = await reloadClientSettings();
    expect(restored.sidebarChatGroupsEnabled, "other client settings are kept").toBe(false);
    await using unrecognised = await mountApp();
    await expectMode("Builder");
    await expect.element(unrecognised.screen.getByText("Thread 0").first()).toBeVisible();
  });

  it("AC-7: the mode shortcut toggles the mode from the composer and types no character", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const chord = defaultToggleChord();
    await using app = await mountApp({ path: SELECTED_THREAD_PATH });
    const composer = app.screen.getByRole("textbox", { name: "Composer" });
    await composer.click();
    await expectMode("Builder");

    await userEvent.keyboard(chord);
    await expectMode("Planner");
    await expect.element(composer).toHaveValue("");

    await userEvent.keyboard(chord);
    await expectMode("Builder");
    await expect.element(composer).toHaveValue("");
  });

  it("AC-7: on macOS Cmd+Option+M, which types a micro sign, is cancelled and toggles the mode", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    await using app = await mountApp({ path: SELECTED_THREAD_PATH });
    const composer = app.screen.getByRole("textbox", { name: "Composer" });
    await composer.click();
    await expectMode("Builder");

    const keydown = new KeyboardEvent("keydown", {
      key: "\u00b5",
      code: "KeyM",
      metaKey: true,
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(() => {
      composer.element().dispatchEvent(keydown);
    });

    expect(keydown.defaultPrevented, "the micro sign is not typed").toBe(true);
    await expectMode("Planner");
    await expect.element(composer).toHaveValue("");
  });

  it("AC-7: the chord the desktop preview forwards as a menu action toggles the mode", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    const listeners = new Set<(action: string) => void>();
    const onMenuAction = (listener: (action: string) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    // The layout reads only `onMenuAction`; the rest of the bridge is not built here.
    window.desktopBridge = { onMenuAction } as unknown as NonNullable<typeof window.desktopBridge>;
    stack.defer(() => {
      delete window.desktopBridge;
    });
    await using _app = await mountApp({ path: SELECTED_THREAD_PATH });
    await expectMode("Builder");

    await act(() => {
      for (const listener of listeners) listener("sidebarMode.toggle");
    });
    await expectMode("Planner");

    await act(() => {
      for (const listener of listeners) listener("sidebarMode.toggle");
    });
    await expectMode("Builder");
  });

  it("AC-7: the model picker chord does not toggle the mode", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using _app = await mountApp({ path: SELECTED_THREAD_PATH });
    await expectMode("Builder");

    await userEvent.keyboard("{Control>}{Shift>}m{/Shift}{/Control}");

    await expectMode("Builder");
  });

  it("AC-8: Toggle Builder/Planner is listed in the keyboard shortcuts with its default and can be rebound", async () => {
    using stack = new DisposableStack();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const mutate = vi.fn(async () => ({ _tag: "Success", value: [] }));
    const environment = {
      environmentId: "env",
      label: "Build workstation",
      serverConfig: {
        keybindings: compileResolvedKeybindingsConfig(DEFAULT_KEYBINDINGS),
        keybindingsConfigPath: null,
        availableEditors: [],
      },
    };
    vi.mocked(useSettingsScope).mockReturnValue({
      scope: { kind: "environment" },
      environment,
      environments: [environment],
      connectedEnvironments: [environment],
      targets: [],
      target: null,
    } as never);
    vi.mocked(atomCommands.useAtomCommand).mockReturnValue(mutate as never);
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.mocked(useEnvironmentsWithScope).mockImplementation(
      (environments) => new Set(environments.map(({ environmentId }) => environmentId)),
    );
    vi.mocked(readEnvironmentScope).mockReturnValue(true);
    stack.defer(() => {
      vi.mocked(useSettingsScope).mockReset();
      vi.mocked(atomCommands.useAtomCommand).mockReset();
      vi.mocked(useEnvironmentScope).mockReset();
      vi.mocked(useEnvironmentsWithScope).mockReset();
      vi.mocked(readEnvironmentScope).mockReset();
    });

    {
      await using screen = await render(
        <RegistryProvider>
          <KeybindingsSettingsPanel />
        </RegistryProvider>,
        { locale: "pt-BR" },
      );
      await expect.element(screen.getByText("Alternar Builder/Planner")).toBeVisible();
    }

    await using screen = await render(
      <RegistryProvider>
        <KeybindingsSettingsPanel />
      </RegistryProvider>,
    );
    const pill = screen.getByRole("button", {
      name: /^Edit shortcut for Toggle Builder\/Planner: (?!Unassigned).+/,
    });
    await expect.element(pill).toBeVisible();
    await pill.click();
    await userEvent.keyboard("{Control>}{Alt>}j{/Alt}{/Control}");
    await screen.getByRole("button", { name: "Save" }).click();
    expect(mutate).toHaveBeenLastCalledWith({
      environmentId: "env",
      input: expect.objectContaining({ command: "sidebarMode.toggle" }),
    });
  });

  it("AC-9: a deep link to a Planner route opens in Planner and a link to a thread opens in Builder", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    {
      await using planner = await mountApp({ path: "/planner/roadmap" });
      await expectMode("Planner");
      await expect.element(planner.screen.getByText("Thread 0")).not.toBeInTheDocument();

      // Navigating into a thread follows the route, and a pick made there is kept on that route.
      planner.router.history.push(SELECTED_THREAD_PATH);
      await expectMode("Builder");
      await modeOption("Planner").click();
      await expectMode("Planner");
      expect(planner.router.state.location.pathname).toBe(SELECTED_THREAD_PATH);
      await expect.element(planner.screen.getByText("Thread 0")).not.toBeInTheDocument();
    }

    await using thread = await mountApp({ path: SELECTED_THREAD_PATH });
    await expectMode("Builder");
    await expect.element(thread.screen.getByText("Thread 0").first()).toBeVisible();
  });

  it("AC-10: the switch works with Tab, Enter and Space and announces the selected mode", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    await using app = await mountApp({ path: SELECTED_THREAD_PATH });
    // Earlier tests click inside removed containers, and the browser keeps that spot as the
    // start of sequential focus navigation. Focusing then blurring the new container moves it here.
    const root = app.screen.container;
    root.tabIndex = -1;
    await act(() => {
      root.focus();
      root.blur();
    });

    await userEvent.tab();
    await expect.element(modeOption("Builder")).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(modeOption("Planner")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expectMode("Planner");

    await userEvent.keyboard("{ArrowLeft}");
    await expect.element(modeOption("Builder")).toHaveFocus();
    await userEvent.keyboard(" ");
    await expectMode("Builder");

    await userEvent.keyboard("{Enter}");
    await expectMode("Builder");
  });

  it("AC-10: page-level accessibility, the assembled sidebar keeps its landmark, names and focus order in both modes", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    await using app = await mountApp({ path: SELECTED_THREAD_PATH, locale: "en" });
    const sidebar = appSidebar(app.screen.container);
    const accessibleName = (element: Element) =>
      (
        element.getAttribute("aria-label") ??
        element.getAttribute("title") ??
        element.textContent ??
        ""
      ).trim();
    const tabbable = () =>
      [
        ...sidebar.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input, [role="combobox"], [tabindex]:not([tabindex="-1"])',
        ),
      ].filter(
        (element) =>
          element.getClientRects().length > 0 && element.closest('[aria-hidden="true"]') === null,
      );

    const switchGroup = sidebar.querySelector('[role="group"][aria-label="Sidebar mode"]');
    expect(switchGroup, "the switch is a named group").not.toBeNull();
    expect(sidebar.querySelectorAll('[role="group"][aria-label="Sidebar mode"]')).toHaveLength(1);

    for (const mode of ["Builder", "Planner"] as const) {
      await modeOption(mode).click();
      await expectMode(mode);
      expect(
        sidebar.querySelectorAll("nav, [role='navigation']").length,
        `${mode}: the sidebar is one navigation landmark`,
      ).toBeLessThanOrEqual(1);
      const label = sidebar.getAttribute("aria-label") ?? "";
      expect(label, `${mode}: the sidebar area is named for its content`).toBe(
        mode === "Planner" ? "Planner" : "Threads",
      );
      const controls = tabbable();
      expect(controls.length).toBeGreaterThan(2);
      for (const control of controls) {
        expect(accessibleName(control), `${mode}: ${control.outerHTML.slice(0, 80)}`).not.toBe("");
      }
      expect(
        controls[0]?.closest('[role="group"]')?.getAttribute("aria-label"),
        `${mode}: focus enters the sidebar at the switch`,
      ).toBe("Sidebar mode");
      const switchControls = controls.filter((control) => control.hasAttribute("aria-pressed"));
      expect(switchControls.map(accessibleName)).toEqual(["Builder", "Planner"]);
      const afterSwitch = controls.slice(controls.indexOf(switchControls.at(-1)!) + 1);
      if (mode === "Planner") {
        const links = afterSwitch.filter((control) => control.tagName === "A");
        expect(links.map(accessibleName).slice(0, PLANNER_SECTIONS.length)).toEqual([
          "Initiatives",
          "Pipeline",
          "Roadmap",
          "Brain",
          "Agents",
          "Canvas",
          "Chat with agents",
        ]);
      } else {
        expect(
          accessibleName(afterSwitch[0]!).length,
          "Builder: the thread header follows the switch",
        ).toBeGreaterThan(0);
      }
    }
  });

  it("AC-11: Builder mode keeps the sidebar as before, with the switch as the only addition", async () => {
    using stack = new DisposableStack();
    mockShellData(stack);
    emptyStorage(stack);
    await using app = await mountApp({ path: SELECTED_THREAD_PATH, locale: "en" });
    const sidebar = appSidebar(app.screen.container);

    await expect.element(modeOption("Builder")).toBeVisible();
    const search = app.screen.getByRole("combobox", { name: "Search threads" });
    await expect.element(search).toBeVisible();
    await expect
      .element(app.screen.getByRole("button", { name: "New thread" }).first())
      .toBeVisible();
    for (const title of ["Thread 0", "Thread 1", "Thread 2"]) {
      await expect.element(app.screen.getByText(title).first()).toBeVisible();
    }
    const switchButton = modeOption("Builder").element();
    const searchBox = search.element();
    expect(
      switchButton.compareDocumentPosition(searchBox) & Node.DOCUMENT_POSITION_FOLLOWING,
      "the switch sits above the thread header",
    ).toBeTruthy();
    expect(sidebar.querySelectorAll("button[aria-pressed]")).toHaveLength(2);
    expect(app.router.state.location.pathname).toBe(SELECTED_THREAD_PATH);
  });
});
