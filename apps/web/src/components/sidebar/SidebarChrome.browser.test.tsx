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
import { render } from "../../../test/render";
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
vi.mock(import("../../state/memory"), () => ({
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
    allowed: environmentId !== "other",
    session: "test",
    connected: true,
    request: memoryRpc,
  }),
}));

function setupMemory() {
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
    await expect
      .element(screen.getByRole("heading", { name: "Memória", exact: true }))
      .toBeVisible();
    for (const name of [/Visão geral/, /Páginas/, /Grafo/, /Atividade/, /Revisão/]) {
      await expect.element(screen.getByRole("button", { name }).first()).toBeVisible();
    }
    await expect.element(screen.getByRole("combobox", { name: "Projeto" })).toBeVisible();
    await expect.element(screen.getByText("Saúde da memória")).toBeVisible();
    await page.viewport(390, 760);
    const title = "Ensaio orbital";
    const body = "Validar o painel sintético antes da entrega.";
    await screen.getByRole("button", { name: /Nova página/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Título" }).fill(title);
    await dialog.getByRole("textbox", { name: "Conteúdo" }).fill(body);
    await dialog.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Páginas", exact: true }).click();
    const search = screen.getByRole("searchbox", { name: "Buscar na memória" });
    await search.fill("inexistente-778");
    await expect.element(screen.getByText("Nenhuma página encontrada")).toBeVisible();
    await search.fill("orbital");
    await screen.getByRole("button", { name: /Ensaio orbital/ }).click();
    await expect.element(dialog.getByText(body)).toBeVisible();
    await expect.element(dialog.getByText(/Origem/)).toBeVisible();
    await dialog.getByText("Comparar versões").click();
    await expect.element(dialog.getByText(/Sem versão anterior/)).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(search).toHaveValue("orbital");

    await screen.getByRole("button", { name: /Ensaio orbital/ }).click();
    await dialog.getByRole("button", { name: "Editar" }).click();
    const revision = "Painel sintético validado.";
    await dialog.getByRole("textbox", { name: "Conteúdo" }).fill(revision);
    await dialog.getByRole("button", { name: "Salvar", exact: true }).click();
    await expect.element(dialog).not.toBeInTheDocument();
    await screen.getByRole("button", { name: /Ensaio orbital/ }).click();
    await dialog.getByText("Comparar versões").click();
    await expect.element(dialog.getByText(body)).toBeVisible();
    await expect.element(dialog.getByText(revision).last()).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("button", { name: title }).click();
    await dialog.getByRole("button", { name: "Excluir", exact: true }).click();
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
    await using screen = await render(<MemoryWorkspace />);
    await screen.getByRole("button", { name: "Import Markdown" }).click();
    const dialog = page.getByRole("dialog");
    const body = "<img src=x onerror=alert(1)>";
    await dialog.getByRole("textbox", { name: "Content" }).fill(body);
    await dialog.getByRole("button", { name: "Preview" }).click();
    await expect.element(dialog.getByText(body)).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: "Import", exact: true }))
      .toBeDisabled();
    expect(memoryRpc).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "import" }));
    await userEvent.keyboard("{Escape}");
    await screen.getByRole("searchbox").fill("synthetic");
    await screen.getByRole("combobox", { name: "Project" }).click();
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
    await screen.getByRole("button", { name: "Graph", exact: true }).click();
    await screen.getByRole("button", { name: "Start", exact: true }).click();
    await screen.getByRole("button", { name: "notes/end.md", exact: true }).click();
    await expect.element(screen.getByText("No links found")).toBeVisible();
    expect(memoryRpc).toHaveBeenCalledWith({ kind: "relations", path: "notes/end.md" });
  });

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
