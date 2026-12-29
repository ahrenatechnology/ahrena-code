import { Cause, Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import {
  ProjectId,
  type OwnedMemoryRequest,
  type OwnedMemoryResult,
  EnvironmentId,
  type ClientSettings,
  type DesktopBridge,
} from "@t3tools/contracts";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";

const state = vi.hoisted(() => ({
  workflowIds: [] as string[],
  localVpnEnabled: false,
  cloudEnabled: false,
}));

vi.mock(import("../../hooks/useSettings"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useClientSettings: ((select?: (settings: ClientSettings) => unknown) =>
      actual.useClientSettings((settings) => {
        const patched = {
          ...settings,
          localVpnIntegrationEnabled: state.localVpnEnabled,
          cloudConnectionsEnabled: state.cloudEnabled,
        };
        return select ? select(patched) : patched;
      })) as typeof actual.useClientSettings,
  };
});

vi.mock(import("../workflows/useWorkflowEnvironmentIds"), async (original) => ({
  ...(await original()),
  useWorkflowEnvironmentIds: () => state.workflowIds.map((id) => EnvironmentId.make(id)),
}));

const memoryRpc = vi.hoisted(() =>
  vi.fn<(action: OwnedMemoryRequest["action"]) => Promise<OwnedMemoryResult | null>>(),
);
const access = vi.hoisted(() => ({ session: "test", allowed: true }));
vi.mock(import("../../state/memory"), async (original) => ({
  ...(await original()),
  useMemoryProjects: () => [
    {
      environmentId: EnvironmentId.make("synthetic"),
      id: ProjectId.make("orbit"),
      title: "Orbit",
      label: "Test",
    },
    {
      environmentId: EnvironmentId.make("other"),
      id: ProjectId.make("orbit"),
      title: "Orbit",
      label: "Other",
    },
  ],
  useMemory: ({ environmentId }) => ({
    allowed: access.allowed && environmentId !== "other",
    session: access.session,
    connected: true,
    request: memoryRpc,
  }),
}));

function setupMemory() {
  access.session = "test";
  access.allowed = true;
  let current: Extract<OwnedMemoryResult, { status: "page" }> | undefined;
  const versions: Extract<OwnedMemoryResult, { status: "history" }>["versions"][number][] = [];
  memoryRpc.mockReset().mockImplementation(async (action) => {
    switch (action.kind) {
      case "health":
        return { status: "ready" };
      case "overview":
        return {
          status: "overview",
          pages: current ? 1 : 0,
          versions: versions.length,
          sessions: 0,
          observations: 0,
        };
      case "create":
      case "edit": {
        const revision = String(versions.length + 1);
        const title = action.body.split("\n")[0]?.slice(2) ?? "";
        current = {
          status: "page",
          path: action.path,
          body: action.body,
          revision,
          title,
          author: null,
          editor: null,
          origin: "manual",
        };
        versions.push({ title, revision, superseded: false });
        return { status: "saved", revision, path: action.path };
      }
      case "delete":
        current = undefined;
        return { status: "deleted", path: action.path, revision: action.revision };
      case "preview":
        return {
          status: "preview",
          body: action.body,
          digest: "a".repeat(64),
          path: "notes/duplicate.md",
          duplicate: true,
        };
      case "history":
        return {
          status: "history",
          path: action.path,
          coverage: "matches",
          versions: versions.map((v) => ({ ...v, superseded: v.revision !== current?.revision })),
        };
      case "page":
        return current ?? { status: "missing" };
      case "search":
      case "pages":
        return {
          status: "hits",
          hits:
            current && (action.kind === "pages" || current.body.includes(action.query))
              ? [current]
              : [],
        };
      default:
        return { status: "unsupported" };
    }
  });
}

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
      <SidebarChromeFooter isElectron={false} />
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
  function setupConnections({
    vpn = false,
    cloud = false,
    bridge,
  }: {
    vpn?: boolean;
    cloud?: boolean;
    bridge: Partial<DesktopBridge> | undefined;
  }): Disposable {
    using _base = setup({ workflowIds: [] });
    state.localVpnEnabled = vpn;
    state.cloudEnabled = cloud;
    const previous = window.desktopBridge;
    if (bridge) window.desktopBridge = bridge as DesktopBridge;
    else delete window.desktopBridge;
    return {
      [Symbol.dispose]() {
        state.localVpnEnabled = false;
        state.cloudEnabled = false;
        if (previous) window.desktopBridge = previous;
        else delete window.desktopBridge;
      },
    };
  }

  async function expectConnections(visible: boolean): Promise<void> {
    await page.viewport(900, 600);
    await using screen = await renderFooter();

    await expect.element(screen.getByRole("button", { name: "Usage" })).toBeVisible();
    const entry = expect.element(screen.getByRole("button", { name: "Connections" }));
    if (visible) await entry.toBeVisible();
    else await entry.not.toBeInTheDocument();
  }

  it("#779/AC-1 #779/AC-2 #779/AC-3 #778/AC-1 and AC-2: opens Memory by keyboard and finds a saved page in a compact view", async () => {
    using _setup = setupConnections({
      vpn: true,
      bridge: {
        getVpnState: vi.fn(),
        getLocalEnvironmentBootstraps: () => [],
        getLocalEnvironmentEnabled: () => false,
      },
    });
    setupMemory();
    await page.viewport(900, 600);
    const root = createRootRoute({
      component: () => (
        <SidebarProvider>
          <SidebarChromeFooter isElectron={false} />
          <Outlet />
        </SidebarProvider>
      ),
    });
    const chat = createRoute({ getParentRoute: () => root, id: "_chat" });
    const index = createRoute({ getParentRoute: () => chat, path: "/" });
    const { MemoryWorkspace } = await import("../MemoryWorkspace");
    const children = [
      index,
      createRoute({ getParentRoute: () => chat, path: "/memory", component: MemoryWorkspace }),
    ];
    const router = createRouter({
      routeTree: root.addChildren([chat.addChildren(children)]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    // The footer and the page share the same history and outlet.
    await using screen = await render(<RouterProvider router={router} />, {
      router: false,
      locale: "pt-BR",
    });
    const connections = screen.getByRole("button", { name: "Conexões" });
    const entry = screen.getByRole("button", { name: "Memória", exact: true });
    await expect.element(connections).toBeVisible();
    connections.element().focus();
    await userEvent.tab();
    await expect.element(entry).toBeVisible();
    await expect.element(entry).toHaveFocus();
    const previous = connections.element().getBoundingClientRect();
    const next = entry.element().getBoundingClientRect();
    expect(next.left).toBeGreaterThanOrEqual(previous.right);
    expect(next.top).toBeLessThan(previous.bottom);
    expect(next.bottom).toBeGreaterThan(previous.top);
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("dialog", { name: "Memória" })).toBeVisible();
    for (const name of [/Visão geral/, /Páginas/, /Grafo/, /Atividade/, /Revisão/]) {
      await expect.element(screen.getByRole("button", { name }).first()).toBeVisible();
    }
    await expect
      .element(screen.getByRole("button", { name: "Global", exact: true }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(screen.getByRole("button", { name: "Projeto", exact: true }))
      .toHaveAttribute("aria-pressed", "false");
    await expect.element(screen.getByText("Saúde da memória")).toBeVisible();
    await page.viewport(390, 760);
    const title = "Ensaio orbital";
    const body = "Validar o painel sintético antes da entrega.";
    await screen.getByRole("button", { name: /Nova página/ }).click();
    const dialog = page.getByRole("dialog").last();
    await dialog.getByRole("textbox", { name: "Título" }).fill(title);
    await dialog.getByRole("textbox", { name: "Conteúdo" }).fill(body);
    await expect.element(dialog.getByRole("radio", { name: "Global" })).toBeChecked();
    await dialog.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect.element(page.getByRole("dialog")).toHaveLength(1);
    expect(memoryRpc).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "create", layer: "global" }),
    );
    await screen.getByRole("button", { name: "Páginas", exact: true }).click();
    const search = screen.getByRole("searchbox", { name: "Buscar na memória" });
    await search.fill("inexistente-778");
    await expect.element(screen.getByText("Nenhuma página encontrada")).toBeVisible();
    await search.fill("orbital");
    await screen.getByRole("button", { name: /Ensaio orbital/ }).click();
    const reader = screen.getByRole("article", { name: title });
    await expect.element(reader.getByText(body)).toBeVisible();
    await expect.element(reader.getByText(/Origem/)).toBeVisible();
    await reader.getByText("Comparar versões").click();
    await expect.element(dialog.getByText(/Sem versão anterior/)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).toHaveLength(1);
    await expect.element(search).toHaveValue("orbital");

    await reader.getByRole("button", { name: "Editar" }).click();
    const revision = "Painel sintético validado.";
    await dialog.getByRole("textbox", { name: "Conteúdo" }).fill(revision);
    await dialog.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect.element(page.getByRole("dialog")).toHaveLength(1);
    await screen.getByRole("button", { name: /Ensaio orbital/ }).click();
    await reader.getByText("Comparar versões").click();
    await expect.element(dialog.getByText(body)).toBeVisible();
    await expect.element(dialog.getByText(revision).last()).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: title }).click();
    await reader.getByRole("button", { name: "Excluir", exact: true }).click();
    expect(memoryRpc).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "delete" }));
    await dialog.getByRole("button", { name: "Confirmar exclusão" }).click();
    await expect.element(screen.getByText("Nenhuma página encontrada")).toBeVisible();
    expect(memoryRpc).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "delete", confirmed: true, revision: "2" }),
    );
  });

  it("#779/AC-2 #779/AC-3 keeps duplicate Markdown inert and clears search on environment switch", async () => {
    setupMemory();
    using _setup = setupConnections({
      bridge: { getLocalEnvironmentBootstraps: () => [], getLocalEnvironmentEnabled: () => false },
    });
    const { MemoryWorkspace } = await import("../MemoryWorkspace");
    await page.viewport(1100, 760);
    await using screen = await render(
      <SidebarProvider>
        <MemoryWorkspace />
      </SidebarProvider>,
    );
    await screen.getByRole("button", { name: "Import Markdown" }).click();
    const dialog = page.getByRole("dialog").last();
    const body = "# Test\n<img src=x onerror=alert(1)>";
    const field = dialog.getByRole("textbox", { name: "Content" });
    for (const invalid of ["No heading", "# Only title", "#    \nBody"]) {
      await field.fill(invalid);
      await expect.element(dialog.getByRole("button", { name: "Preview" })).toBeDisabled();
    }
    await dialog.getByRole("textbox", { name: "Content" }).fill(body);
    await dialog.getByRole("button", { name: "Preview" }).click();
    await expect.element(dialog.getByText(/<img src=/)).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Import", exact: true }))
      .toBeDisabled();
    expect(memoryRpc).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "import" }));
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("searchbox").fill("synthetic");
    await screen.getByRole("combobox", { name: "Environment" }).click();
    await page.getByRole("option", { name: /Other/ }).click();
    await expect.element(screen.getByText(/Memory requires write access/)).toBeVisible();
    await expect.element(screen.getByRole("searchbox")).not.toBeInTheDocument();
  });

  it("#779/AC-1 #779/AC-3 opens from the Electron footer and follows only returned edges", async () => {
    using _setup = setupConnections({
      vpn: true,
      bridge: {
        getVpnState: vi.fn(),
        getLocalEnvironmentBootstraps: () => [],
        getLocalEnvironmentEnabled: () => false,
      },
    });
    await page.viewport(1100, 760);
    memoryRpc.mockReset().mockImplementation(async (action) => {
      if (action.kind === "pages")
        return {
          status: "hits",
          hits: [{ path: "notes/start.md", title: "Start", revision: "1" }],
        };
      if (action.kind === "relations")
        return {
          status: "relations",
          path: action.path,
          truncated: false,
          edges:
            action.path === "notes/start.md" ? [{ direction: "link", path: "notes/end.md" }] : [],
        };
      return { status: "unsupported" };
    });
    const { MemoryWorkspace } = await import("../MemoryWorkspace");
    const root = createRootRoute({
      component: () => (
        <SidebarProvider>
          <SidebarChromeFooter isElectron />
          <Outlet />
        </SidebarProvider>
      ),
    });
    const index = createRoute({ getParentRoute: () => root, path: "/" });
    const target = createRoute({
      getParentRoute: () => root,
      path: "/memory",
      component: MemoryWorkspace,
    });
    const router = createRouter({
      routeTree: root.addChildren([index, target]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    // Exercise navigation through the footer and the routed outlet together.
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    await screen.getByRole("button", { name: "Memory", exact: true }).click();
    await screen.getByText("Graph preview").click();
    await expect.element(screen.getByText("Link list")).toBeVisible();
    await screen.getByRole("button", { name: "Graph", exact: true }).click();
    await screen.getByRole("button", { name: "Start", exact: true }).click();
    const node = screen.getByRole("button", { name: "notes/end.md", exact: true });
    await expect.element(node).toBeVisible();
    node.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("No links found")).toBeVisible();
    expect(memoryRpc).toHaveBeenCalledWith(
      { kind: "relations", path: "notes/end.md" },
      expect.any(AbortSignal),
    );
  });

  it("#779/AC-1 retries the overview independently of pages", async () => {
    using _setup = setupConnections({
      bridge: { getLocalEnvironmentBootstraps: () => [], getLocalEnvironmentEnabled: () => false },
    });
    setupMemory();
    let count = 0;
    memoryRpc.mockImplementation(async (action) => {
      if (action.kind === "pages")
        return {
          status: "hits",
          hits: [{ path: "notes/example.md", title: "Example", revision: "1" }],
        };
      if (action.kind === "overview" && count++ > 0)
        return { status: "overview", pages: 1, versions: 1, observations: 0, sessions: 0 };
      return null;
    });
    const { MemoryWorkspace } = await import("../MemoryWorkspace");
    await using screen = await render(
      <SidebarProvider>
        <MemoryWorkspace />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("Example")).toBeVisible();
    await screen.getByRole("alert").getByRole("button", { name: "Retry" }).click();
    await expect.element(screen.getByText("Page count")).toBeVisible();
    expect(memoryRpc.mock.calls.filter(([a]) => a.kind === "pages")).toHaveLength(1);
  });

  it("#780/AC-1 shows activity stages and reviews a real proposal after a conflict", async () => {
    using _setup = setupConnections({
      bridge: { getLocalEnvironmentBootstraps: () => [], getLocalEnvironmentEnabled: () => false },
    });
    setupMemory();
    let pending = true;
    let conflict = true;
    memoryRpc.mockImplementation(async (action) => {
      switch (action.kind) {
        case "retrieval":
        case "delivery":
          return {
            status: "activity",
            retention: "runtime",
            source: "auto",
            stage: action.kind === "delivery" ? "adapterAccepted" : "retrieval",
            events:
              action.kind === "delivery" ? [] : [{ lookupId: "lookup", at: 100, pageCount: 2 }],
          };
        case "suggestions":
          return {
            status: "suggestions",
            retention: "runtime",
            proposals: pending
              ? [
                  {
                    path: "notes/test.md",
                    body: "Confirm orbit",
                    revision: "proposal",
                    author: "synthetic",
                  },
                ]
              : [],
          };
        case "review":
          if (conflict) {
            conflict = false;
            return { status: "conflict" };
          }
          pending = false;
          return { status: "saved", revision: "saved", path: "notes/test.md" };
        default:
          return { status: "unsupported" };
      }
    });
    const { MemoryWorkspace } = await import("../MemoryWorkspace");
    await using screen = await render(
      <SidebarProvider>
        <MemoryWorkspace />
      </SidebarProvider>,
    );
    const activity = screen.getByRole("button", { name: "Activity" });
    await expect.element(activity).toBeEnabled();
    await activity.click();
    await expect.element(screen.getByText("Retrieved pages")).toBeVisible();
    await expect.element(screen.getByText("No activity yet")).toBeVisible();
    await screen.getByRole("button", { name: "Review" }).click();
    await expect.element(screen.getByText("Confirm orbit")).toBeVisible();
    const accept = screen.getByRole("button", { name: "Accept and save" });
    await accept.click();
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await accept.click();
    await expect.element(screen.getByText("No pending suggestions")).toBeVisible();
    expect(memoryRpc).toHaveBeenCalledWith(
      {
        kind: "review",
        decision: "accept",
        revision: "proposal",
      },
      expect.any(AbortSignal),
    );
  });

  it("#779/AC-2 confirms the exact preview and saves a message only after review", async () => {
    using _setup = setupConnections({
      bridge: { getLocalEnvironmentBootstraps: () => [], getLocalEnvironmentEnabled: () => false },
    });
    setupMemory();
    const { MemoryDialog } = await import("../MemoryWorkspace");
    const close = vi.fn();
    const saved = vi.fn();
    const body = "# Title\nText";
    const digest = "b".repeat(64);
    memoryRpc
      .mockResolvedValueOnce({
        status: "preview",
        path: "notes/test.md",
        body,
        digest,
        duplicate: false,
      })
      .mockResolvedValueOnce({ status: "saved", path: "notes/test.md", revision: "done" });
    await using screen = await render(
      <MemoryDialog initial={{ mode: "import" }} request={memoryRpc} close={close} saved={saved} />,
    );
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Content" }).fill(body);
    await dialog.getByRole("button", { name: "Preview" }).click();
    await dialog.getByRole("button", { name: "Import", exact: true }).click();
    expect(memoryRpc).toHaveBeenCalledWith({ kind: "import", body, digest, confirmed: true });
    await screen.rerender(
      <MemoryDialog
        key="message"
        initial={{ mode: "create" }}
        message="From chat"
        projectName="Orbit"
        request={memoryRpc}
        close={close}
        saved={saved}
      />,
    );
    await expect.element(dialog.getByRole("textbox", { name: "Content" })).toHaveValue("From chat");
    await dialog.getByRole("textbox", { name: "Title" }).fill("Flight");
    expect(memoryRpc).toHaveBeenCalledTimes(2);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    expect(memoryRpc).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "create", body: "# Flight\n\nFrom chat" }),
    );
  });

  it("#779/AC-1 keeps a local comparison after rename despite partial history", async () => {
    using _setup = setupConnections({
      bridge: { getLocalEnvironmentBootstraps: () => [], getLocalEnvironmentEnabled: () => false },
    });
    setupMemory();
    const { MemoryDialog } = await import("../MemoryWorkspace");
    const current = {
      status: "page",
      title: "New",
      revision: "2",
      path: "notes/test.md",
      origin: "manual",
      author: null,
      editor: null,
      body: "# New\nLatest",
    } as const;
    memoryRpc.mockResolvedValueOnce({
      status: "history",
      path: current.path,
      coverage: "matches",
      versions: [],
    });
    await using _screen = await render(
      <MemoryDialog
        initial={{ mode: "read", page: current }}
        previous={{ ...current, title: "Old", body: "# Old\nFirst", revision: "1" }}
        request={memoryRpc}
        close={vi.fn()}
        saved={vi.fn()}
      />,
    );
    const dialog = page.getByRole("dialog");
    await dialog.getByText("Compare versions").click();
    await expect.element(dialog.getByText("First")).toBeVisible();
    await expect.element(dialog.getByText("Old")).toBeVisible();
  });

  it("#779/AC-2 ignores delayed pages after session replacement and revocation", async () => {
    using _setup = setupConnections({
      bridge: { getLocalEnvironmentBootstraps: () => [], getLocalEnvironmentEnabled: () => false },
    });
    setupMemory();
    const delayed = Promise.withResolvers<OwnedMemoryResult>();
    const started = Promise.withResolvers<void>();
    let first = true;
    memoryRpc.mockImplementation(async (action) => {
      if (action.kind !== "pages") return null;
      if (first) {
        first = false;
        started.resolve();
        return delayed.promise;
      }
      return { status: "hits", hits: [] };
    });
    const { MemoryWorkspace } = await import("../MemoryWorkspace");
    await using screen = await render(
      <SidebarProvider>
        <MemoryWorkspace />
      </SidebarProvider>,
    );
    await started.promise;
    access.session = "replacement";
    await screen.rerender(
      <SidebarProvider>
        <MemoryWorkspace />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText("No pages yet")).toBeVisible();
    delayed.resolve({
      status: "hits",
      hits: [{ path: "notes/old.md", title: "Stale", revision: "1" }],
    });
    await delayed.promise;
    await expect.element(screen.getByText("Stale")).not.toBeInTheDocument();
    access.allowed = false;
    await screen.rerender(
      <SidebarProvider>
        <MemoryWorkspace />
      </SidebarProvider>,
    );
    await expect.element(screen.getByText(/Memory requires write access/)).toBeVisible();
    setupMemory();
  });

  function clickWithFakeClock(element: Element) {
    if (!(element instanceof HTMLButtonElement)) throw new Error("Expected a button");
    return act(() => element.click());
  }

  it("#779/AC-1 #780/AC-1 recovers a stalled graph preview and activity without accepting late reads", async () => {
    using _setup = setupConnections({
      bridge: { getLocalEnvironmentBootstraps: () => [], getLocalEnvironmentEnabled: () => false },
    });
    setupMemory();
    const stalled = Promise.withResolvers<OwnedMemoryResult>();
    const started = new Set<string>();
    memoryRpc.mockImplementation(async (action) => {
      if (action.kind === "pages")
        return {
          status: "hits",
          hits: [{ title: "Example", path: "notes/start.md", revision: "1" }],
        };
      if (action.kind === "overview")
        return { status: "overview", pages: 1, versions: 1, sessions: 0, observations: 0 };
      if (action.kind === "relations" || action.kind === "retrieval") {
        if (!started.has(action.kind)) {
          started.add(action.kind);
          return stalled.promise;
        }
        if (action.kind === "relations")
          return { status: "relations", path: action.path, edges: [], truncated: false };
      }
      return {
        status: "activity",
        stage: action.kind === "delivery" ? "adapterAccepted" : "retrieval",
        source: "auto",
        retention: "runtime",
        events: [],
      };
    });
    const { MemoryWorkspace } = await import("../MemoryWorkspace");
    await using screen = await render(
      <SidebarProvider>
        <MemoryWorkspace />
      </SidebarProvider>,
    );
    const preview = screen.getByRole("button", { name: "Graph preview" });
    await expect.element(preview).toBeVisible();
    using _timers = fakeTimers();
    const retry = screen.getByRole("button", { name: "Retry" });
    await clickWithFakeClock(preview.element());
    await act(() => vi.advanceTimersByTimeAsync(15000));
    await clickWithFakeClock(retry.element());
    expect(screen.getByText("No links found").query()).not.toBeNull();
    await clickWithFakeClock(screen.getByRole("button", { name: "Activity" }).element());
    await act(() => vi.advanceTimersByTimeAsync(15000));
    await clickWithFakeClock(retry.element());
    await act(() => stalled.resolve({ status: "denied" }));
    expect(screen.getByText("Retrieved pages").query()).not.toBeNull();
    expect(retry.query()).toBeNull();
    expect(screen.getByRole("alert").query()).toBeNull();
  });

  it("#779/OBS-1 #780/AC-1 times out reads, reconciles a decision before retry and ignores late completion", async () => {
    using _setup = setupConnections({
      bridge: { getLocalEnvironmentBootstraps: () => [], getLocalEnvironmentEnabled: () => false },
    });
    setupMemory();
    using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const blocked = Promise.withResolvers<OwnedMemoryResult>();
    const decision = Promise.withResolvers<OwnedMemoryResult>();
    const refreshed = Promise.withResolvers<OwnedMemoryResult>();
    const proposals = {
      status: "suggestions",
      retention: "runtime",
      proposals: [{ revision: "pending", path: "notes/check.md", body: "Check", author: "test" }],
    } as const;
    let reads = 0;
    memoryRpc.mockImplementation(async (action) => {
      if (action.kind === "suggestions") {
        reads++;
        if (reads === 1) return blocked.promise;
        return reads === 2 ? proposals : refreshed.promise;
      }
      if (action.kind === "review") return decision.promise;
      return null;
    });
    const { MemoryWorkspace } = await import("../MemoryWorkspace");
    await using screen = await render(
      <SidebarProvider>
        <MemoryWorkspace />
      </SidebarProvider>,
    );
    using _timers = fakeTimers();
    const review = screen.getByRole("button", { name: "Review" });
    await clickWithFakeClock(review.element());
    await act(() => vi.advanceTimersByTimeAsync(15000));
    expect(screen.getByRole("button", { name: "Retry" }).query()).not.toBeNull();
    await clickWithFakeClock(screen.getByRole("button", { name: "Retry" }).element());
    const accept = screen.getByRole("button", { name: "Accept and save" });
    await clickWithFakeClock(accept.element());
    await clickWithFakeClock(screen.getByRole("button", { name: "Activity" }).element());
    await act(() => vi.advanceTimersByTimeAsync(15000));
    await clickWithFakeClock(review.element());
    expect(reads).toBe(3);
    expect(accept.query()).toBeNull();
    await act(() => refreshed.resolve({ ...proposals, proposals: [] }));
    await act(() => decision.resolve({ status: "duplicate" }));
    await act(() => blocked.resolve(proposals));
    await expect.element(screen.getByText(/Could not confirm the result/)).toBeVisible();
    await expect.element(screen.getByText("No pending suggestions")).toBeVisible();
    expect(memoryRpc.mock.calls.filter(([a]) => a.kind === "review")).toHaveLength(1);
    expect(warn.mock.calls).toEqual([
      [{ operation: "suggestions", category: "timeout" }],
      [{ operation: "review", category: "timeout" }],
    ]);
  });

  it("#779/OBS-1 strips command failure details and ignores failures after deadline cancellation", async () => {
    const { memoryCommandValue } = await import("../../state/memory");
    using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const sentinel = "PRIVATE_COMMAND_779";
    const failure: AsyncResult.Failure<OwnedMemoryResult, unknown> = AsyncResult.failure(
      Cause.fail({ message: sentinel, query: sentinel, path: sentinel }),
    );
    expect(memoryCommandValue("search", failure)).toBeNull();
    expect(
      memoryCommandValue("review", AsyncResult.failure(Cause.die(new Error(sentinel)))),
    ).toBeNull();
    expect(
      memoryCommandValue("page", AsyncResult.failure(Cause.fail(new Cause.TimeoutError(sentinel)))),
    ).toBeNull();
    const unavailable = { status: "unavailable", correlationId: sentinel } as const;
    expect(memoryCommandValue("review", AsyncResult.success(unavailable))).toBe(unavailable);
    const cancelled = AbortSignal.abort();
    expect(memoryCommandValue("review", failure, cancelled)).toBeNull();
    memoryCommandValue("review", AsyncResult.success(unavailable), cancelled);
    memoryCommandValue("review", AsyncResult.success({ status: "conflict" } as const));
    expect(warn.mock.calls).toEqual([
      [{ operation: "search", category: "command" }],
      [{ operation: "review", category: "exception" }],
      [{ operation: "page", category: "timeout" }],
      [{ operation: "review", category: "unavailable" }],
    ]);
  });

  it("#779/OBS-1 reports only fixed fields on search and uncertain review exceptions", async () => {
    using _setup = setupConnections({
      bridge: { getLocalEnvironmentBootstraps: () => [], getLocalEnvironmentEnabled: () => false },
    });
    setupMemory();
    const sentinel = "PRIVATE_SYNTHETIC_779";
    const error = Object.assign(new Error(sentinel), {
      name: sentinel,
      traceId: sentinel,
      path: sentinel,
    });
    let reads = 0;
    memoryRpc.mockImplementation(async (action) => {
      if (action.kind === "suggestions")
        return {
          status: "suggestions",
          retention: "runtime",
          proposals:
            reads++ === 0
              ? [{ path: "notes/private.md", body: sentinel, revision: sentinel, author: sentinel }]
              : [],
        };
      if (action.kind === "search" || action.kind === "review") throw error;
      if (action.kind === "overview")
        return { status: "overview", pages: 0, versions: 0, sessions: 0, observations: 0 };
      return { status: "hits", hits: [] };
    });
    const { MemoryWorkspace } = await import("../MemoryWorkspace");
    await using screen = await render(
      <SidebarProvider>
        <MemoryWorkspace />
      </SidebarProvider>,
    );
    using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await screen.getByRole("searchbox").fill(sentinel);
    await expect.element(screen.getByRole("alert")).toBeVisible();
    await screen.getByRole("button", { name: "Review" }).click();
    await screen.getByRole("button", { name: "Reject" }).click();
    await expect.element(screen.getByText(/Could not confirm the result/)).toBeVisible();
    await expect.element(screen.getByText("No pending suggestions")).toBeVisible();
    expect(memoryRpc.mock.calls.filter(([a]) => a.kind === "review")).toHaveLength(1);
    expect(warn.mock.calls).toEqual([
      [{ operation: "search", category: "exception" }],
      [{ operation: "review", category: "exception" }],
    ]);
  });

  it.each(["conflict", "duplicate", "saved"] as const)(
    "#780/AC-1 preserves %s across tabs and clears it with the session",
    async (status) => {
      using _setup = setupConnections({
        bridge: {
          getLocalEnvironmentBootstraps: () => [],
          getLocalEnvironmentEnabled: () => false,
        },
      });
      setupMemory();
      const decision = Promise.withResolvers<OwnedMemoryResult>();
      memoryRpc.mockImplementation(async (action) => {
        if (action.kind === "suggestions")
          return {
            status: "suggestions",
            retention: "runtime",
            proposals: [
              { revision: "pending", path: "notes/check.md", body: "Check", author: "test" },
            ],
          };
        if (action.kind === "review") return decision.promise;
        return null;
      });
      const { MemoryWorkspace } = await import("../MemoryWorkspace");
      await using screen = await render(
        <SidebarProvider>
          <MemoryWorkspace />
        </SidebarProvider>,
      );
      const review = screen.getByRole("button", { name: "Review" });
      await review.click();
      await screen.getByRole("button", { name: "Accept and save" }).click();
      await screen.getByRole("button", { name: "Activity" }).click();
      await act(() =>
        decision.resolve(
          status === "saved" ? { status, path: "notes/check.md", revision: "done" } : { status },
        ),
      );
      await review.click();
      const outcome = screen.getByText(
        status === "saved"
          ? /Saved/
          : status === "duplicate"
            ? /already exists/
            : /suggestion changed/,
      );
      await expect.element(outcome).toBeVisible();
      access.session = "next";
      await screen.rerender(
        <SidebarProvider>
          <MemoryWorkspace />
        </SidebarProvider>,
      );
      await review.click();
      await expect.element(outcome).not.toBeInTheDocument();
      setupMemory();
    },
  );

  it("#779/AC-1 ignores an older preview read after a newer search and disables linked nodes while busy", async () => {
    using _setup = setupConnections({
      bridge: { getLocalEnvironmentBootstraps: () => [], getLocalEnvironmentEnabled: () => false },
    });
    setupMemory();
    const earlier = Promise.withResolvers<OwnedMemoryResult>();
    const note = {
      status: "page",
      title: "Latest",
      revision: "two",
      path: "notes/new.md",
      origin: "manual",
      body: "Latest content",
      author: null,
      editor: null,
    } as const;
    memoryRpc.mockImplementation(async (action) => {
      if (action.kind === "pages")
        return { status: "hits", hits: [{ title: "Old", path: "notes/old.md", revision: "one" }] };
      if (action.kind === "relations")
        return {
          status: "relations",
          path: action.path,
          truncated: false,
          edges: [{ path: note.path, direction: "link" }],
        };
      if (action.kind === "search") return { status: "hits", hits: [note] };
      if (action.kind === "page") return action.path === note.path ? note : earlier.promise;
      return null;
    });
    const { MemoryWorkspace } = await import("../MemoryWorkspace");
    await using screen = await render(
      <SidebarProvider>
        <MemoryWorkspace />
      </SidebarProvider>,
    );
    await screen.getByText("Graph preview").click();
    await screen.getByRole("button", { name: "notes/old.md" }).click();
    expect(screen.getByRole("button", { name: note.path }).element().hasAttribute("disabled")).toBe(
      true,
    );
    await screen.getByRole("searchbox").fill("Latest");
    await screen.getByRole("button", { name: "Latest", exact: true }).click();
    await act(() =>
      earlier.resolve({ ...note, title: "Stale", body: "Stale content", path: "notes/old.md" }),
    );
    await expect.element(page.getByRole("dialog").getByText("Latest content")).toBeVisible();
  });

  it.each(["revoke", "replace"])(
    "#780/AC-1 discards a late review reply after %s",
    async (change) => {
      using _setup = setupConnections({
        bridge: {
          getLocalEnvironmentBootstraps: () => [],
          getLocalEnvironmentEnabled: () => false,
        },
      });
      setupMemory();
      const decision = Promise.withResolvers<OwnedMemoryResult>();
      memoryRpc.mockImplementation(async (action) => {
        if (action.kind === "suggestions")
          return {
            status: "suggestions",
            retention: "runtime",
            proposals: [
              { revision: "pending", path: "notes/check.md", body: "Check", author: "test" },
            ],
          };
        if (action.kind === "review") return decision.promise;
        return null;
      });
      const { MemoryWorkspace } = await import("../MemoryWorkspace");
      await using screen = await render(
        <SidebarProvider>
          <MemoryWorkspace />
        </SidebarProvider>,
      );
      const review = screen.getByRole("button", { name: "Review" });
      await review.click();
      await screen.getByRole("button", { name: "Reject" }).click();
      if (change === "revoke") access.allowed = false;
      else access.session = "other";
      await screen.rerender(
        <SidebarProvider>
          <MemoryWorkspace />
        </SidebarProvider>,
      );
      if (!access.allowed) {
        await expect.element(screen.getByText(/Memory requires write access/)).toBeVisible();
        access.allowed = true;
        await screen.rerender(
          <SidebarProvider>
            <MemoryWorkspace />
          </SidebarProvider>,
        );
      }
      await review.click();
      await act(() => decision.resolve({ status: "denied" }));
      await expect.element(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
      await expect.element(screen.getByText(/Access denied/)).not.toBeInTheDocument();
      setupMemory();
    },
  );

  it("is absent with the default settings, even when the desktop bridge exposes both states", async () => {
    using _setup = setupConnections({ bridge: { getVpnState: vi.fn(), getAwsState: vi.fn() } });
    await expectConnections(false);
  });

  it("is shown when the local VPN flag is on and the desktop bridge exposes the VPN state", async () => {
    using _setup = setupConnections({ vpn: true, bridge: { getVpnState: vi.fn() } });
    await expectConnections(true);
  });

  it("#427/AC-1 is shown when only the cloud flag is on and the desktop bridge exposes the AWS state", async () => {
    using _setup = setupConnections({ cloud: true, bridge: { getAwsState: vi.fn() } });
    await expectConnections(true);
  });

  it("#427/AC-2 is shown when both flags are on and the desktop bridge exposes both states", async () => {
    using _setup = setupConnections({
      vpn: true,
      cloud: true,
      bridge: { getVpnState: vi.fn(), getAwsState: vi.fn() },
    });
    await expectConnections(true);
  });

  it("#427/AC-3 is absent when the cloud flag is on but the bridge only exposes the VPN state", async () => {
    using _setup = setupConnections({ cloud: true, bridge: { getVpnState: vi.fn() } });
    await expectConnections(false);
  });

  it("is absent without a desktop bridge, even when the local VPN flag is on", async () => {
    using _setup = setupConnections({ vpn: true, bridge: undefined });
    await expectConnections(false);
  });

  it("#427/AC-3 is absent without a desktop bridge, even when both flags are on", async () => {
    using _setup = setupConnections({ vpn: true, cloud: true, bridge: undefined });
    await expectConnections(false);
  });
});

const voice = vi.hoisted(() => ({
  cancel: vi.fn(),
  blocked: false,
  commit: (_text: string) => {},
}));
vi.mock("../../speech/useEnvironmentSpeechInput", async (original) => {
  const react = await import("react");
  return {
    ...(await original<typeof import("../../speech/useEnvironmentSpeechInput")>()),
    useEnvironmentSpeechInput(input: { commitDraft: (text: string) => void }) {
      const [phase, set] = react.useState("idle");
      voice.commit = input.commitDraft;
      return {
        available: true,
        state: { phase, errorCode: voice.blocked ? "microphone-blocked" : undefined },
        setup: { open: false },
        transcriptionEnvironmentLabel: "Synthetic speech",
        cancel: voice.cancel,
        start: () => set(voice.blocked ? "error" : "recording"),
        stop: () => {
          set("idle");
          input.commitDraft("Orbit");
        },
      };
    },
  };
});

it("#780/AC-2 reviews synthetic dictation before searching or saving", async () => {
  setupMemory();
  voice.blocked = false;
  voice.cancel.mockClear();
  const { MemoryWorkspace } = await import("../MemoryWorkspace");
  await using screen = await render(
    <SidebarProvider>
      <MemoryWorkspace />
    </SidebarProvider>,
  );
  const start = async (label: string) => {
    await screen.getByRole("button", { name: label }).click();
    await page.getByRole("button", { name: "Start voice input" }).click();
    await page.getByRole("button", { name: "Stop voice input" }).click();
  };
  await start("Dictate search");
  const transcript = page.getByRole("textbox", { name: "Transcript" });
  await expect.element(transcript).toHaveValue("Orbit");
  expect(memoryRpc.mock.calls.some(([a]) => a.kind === "search")).toBe(false);
  await transcript.fill("Updated");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await expect.element(screen.getByRole("searchbox")).toHaveValue("Updated");
  await screen.getByRole("button", { name: "New page" }).click();
  await start("Dictate content");
  await page.getByRole("button", { name: "Use transcript" }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Content", exact: true }))
    .toHaveValue("Orbit");
  expect(memoryRpc.mock.calls.some(([a]) => a.kind === "create")).toBe(false);
  expect(voice.cancel).toHaveBeenCalled();
});
it("#780/AC-2 cancels blocked dictation and discards late transcripts", async () => {
  setupMemory();
  voice.blocked = true;
  const { MemoryWorkspace } = await import("../MemoryWorkspace");
  await using screen = await render(
    <SidebarProvider>
      <MemoryWorkspace />
    </SidebarProvider>,
  );
  await screen.getByRole("button", { name: "Dictate search" }).click();
  await page.getByRole("button", { name: "Start voice input" }).click();
  await expect
    .element(page.getByText("Allow microphone access in your browser or system settings."))
    .toBeVisible();
  const late = voice.commit;
  await userEvent.keyboard("{Escape}");
  await act(() => late("Stale"));
  await expect.element(screen.getByRole("searchbox")).toHaveValue("");
  voice.blocked = false;
});

it("#780/AC-2 discards recording and late speech after a memory session change", async () => {
  setupMemory();
  voice.blocked = false;
  voice.cancel.mockClear();
  const { MemoryWorkspace } = await import("../MemoryWorkspace");
  await using screen = await render(
    <SidebarProvider>
      <MemoryWorkspace />
    </SidebarProvider>,
  );
  const entry = screen.getByRole("button", { name: "Dictate search" });
  entry.element().focus();
  await userEvent.keyboard("{Enter}");
  await page.getByRole("button", { name: "Start voice input" }).click();
  await expect.element(page.getByRole("button", { name: "Stop voice input" })).toBeVisible();
  const late = voice.commit;
  access.session = "new";
  await screen.rerender(
    <SidebarProvider>
      <MemoryWorkspace />
    </SidebarProvider>,
  );
  await expect.element(page.getByRole("dialog")).toHaveLength(1);
  expect(voice.cancel).toHaveBeenCalled();
  await act(() => late("Old transcript"));
  await expect.element(screen.getByRole("searchbox")).toHaveValue("");
  expect(memoryRpc.mock.calls.some(([a]) => a.kind === "search")).toBe(false);
  setupMemory();
});

it("#1045/AC-3 reads Global by default, switches to Project and writes to the picked layer", async () => {
  setupMemory();
  memoryRpc.mockImplementation(async (action) => {
    if (action.kind === "pages")
      return {
        status: "hits",
        hits: [
          {
            path: "notes/a.md",
            title: "Shared rule",
            revision: "1",
            layer: action.layer ?? "global",
          },
        ],
      };
    if (action.kind === "create") return { status: "saved", path: action.path, revision: "2" };
    return null;
  });
  const { MemoryWorkspace } = await import("../MemoryWorkspace");
  await using screen = await render(
    <SidebarProvider>
      <MemoryWorkspace />
    </SidebarProvider>,
  );
  await expect.element(screen.getByRole("button", { name: /Shared rule\s*Global/ })).toBeVisible();
  expect(memoryRpc).toHaveBeenCalledWith(
    { kind: "pages", layer: "global" },
    expect.any(AbortSignal),
  );
  await screen.getByRole("button", { name: "Project", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: /Shared rule\s*Project/ })).toBeVisible();
  expect(memoryRpc).toHaveBeenCalledWith(
    { kind: "pages", layer: "project" },
    expect.any(AbortSignal),
  );
  await screen.getByRole("button", { name: "New page" }).click();
  const dialog = page.getByRole("dialog", { name: "New page" });
  await expect.element(dialog.getByRole("radio", { name: "Global" })).toBeChecked();
  await dialog.getByRole("radio", { name: /^Project/ }).click();
  await dialog.getByRole("textbox", { name: "Title" }).fill("Local port");
  await dialog.getByRole("textbox", { name: "Content" }).fill("Use 4100.");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  expect(memoryRpc).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "create",
      body: "# Local port\n\nUse 4100.",
      layer: "project",
    }),
  );
});

it("#1045/AC-3 filters search by scope and badges each hit", async () => {
  setupMemory();
  memoryRpc.mockImplementation(async (action) => {
    if (action.kind === "search")
      return {
        status: "hits",
        hits: [
          { path: "notes/a.md", title: "Shared rule", revision: "1", layer: "global" as const },
          { path: "notes/b.md", title: "Local rule", revision: "1", layer: "project" as const },
        ].filter((hit) => !action.layer || hit.layer === action.layer),
      };
    if (action.kind === "pages") return { status: "hits", hits: [] };
    return null;
  });
  const { MemoryWorkspace } = await import("../MemoryWorkspace");
  await using screen = await render(
    <SidebarProvider>
      <MemoryWorkspace initialSection="pages" />
    </SidebarProvider>,
  );
  await screen.getByRole("searchbox", { name: "Search memory" }).fill("rule");
  const filter = screen.getByRole("group", { name: "Search scope" });
  await expect
    .element(filter.getByRole("button", { name: "Both" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("button", { name: /Shared rule\s*Global/ })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Local rule\s*Project/ })).toBeVisible();
  await filter.getByRole("button", { name: "Project" }).click();
  await expect.element(screen.getByRole("button", { name: /Shared rule/ })).not.toBeInTheDocument();
  expect(memoryRpc).toHaveBeenCalledWith(
    { kind: "search", query: "rule", layer: "project" },
    expect.any(AbortSignal),
  );
});

it("#1045/AC-3 renders page Markdown in the reader and the editor preview", async () => {
  setupMemory();
  const note = {
    status: "page",
    path: "notes/md.md",
    title: "Rules",
    revision: "1",
    origin: "manual",
    author: null,
    editor: null,
    layer: "global",
    body: "# Rules\n\n## When it applies\n\n- Every repository",
  } as const;
  memoryRpc.mockImplementation(async (action) => {
    if (action.kind === "pages") return { status: "hits", hits: [note] };
    if (action.kind === "page") return note;
    return null;
  });
  const { MemoryWorkspace } = await import("../MemoryWorkspace");
  await using screen = await render(
    <SidebarProvider>
      <MemoryWorkspace initialSection="pages" />
    </SidebarProvider>,
  );
  await screen.getByRole("button", { name: /Rules/ }).click();
  const reader = screen.getByRole("article", { name: "Rules" });
  await expect.element(reader.getByRole("heading", { name: "When it applies" })).toBeVisible();
  await expect.element(reader.getByRole("listitem")).toHaveTextContent("Every repository");
  await reader.getByRole("button", { name: "Edit" }).click();
  const preview = page.getByRole("region", { name: "Preview" });
  await expect.element(preview.getByRole("heading", { name: "When it applies" })).toBeVisible();
  await page.getByRole("textbox", { name: "Content" }).fill("## Changed");
  await expect.element(preview.getByRole("heading", { name: "Changed" })).toBeVisible();
});

it("#1045 shows the memory service status in the navigation footer", async () => {
  setupMemory();
  const status = Atom.make(
    Effect.succeed({ state: "ready", enabled: true, restartCount: 0, reason: null } as const),
  ).pipe(Atom.keepAlive);
  using _status = vi.spyOn(serverEnvironment, "ownedMemoryStatus").mockReturnValue(status);
  const { MemoryWorkspace } = await import("../MemoryWorkspace");
  await using screen = await render(
    <SidebarProvider>
      <MemoryWorkspace />
    </SidebarProvider>,
  );
  const nav = screen.getByRole("navigation", { name: "Memory sections" });
  await expect.element(nav.getByRole("status")).toHaveTextContent("Running");
});
