import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsState,
  type DesktopBridge,
  type DesktopSsmAction,
  type DesktopSsmConnectionConfig,
  type DesktopSsmConnectionView,
  type DesktopSsmSshConfigImport,
  type DesktopSsmState,
} from "@t3tools/contracts";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { toastManager } from "../ui/toast";
import type { SsmConnectionDraft, SsmSectionActions, SsmSectionView } from "./connectionsView";
import { useAwsConnections } from "./useAwsConnections";
import { openTunnelIds } from "./SsmConnections.logic";
import { useSsmConnections } from "./useSsmConnections";

const config: DesktopSsmConnectionConfig = {
  id: "workstation",
  label: "Workstation",
  kind: "ssh-over-ssm",
  sessionId: "acme",
  region: "sa-east-1",
  targetId: "i-0a1b2c3d4e5f67890",
  sshUser: "ubuntu",
  forwards: [{ localPort: 14720, remotePort: 4720, label: "Ahrena Code" }],
};

const connection = (
  overrides: Partial<DesktopSsmConnectionView> = {},
  cfg: DesktopSsmConnectionConfig = config,
): DesktopSsmConnectionView => ({
  config: cfg,
  state: "down",
  since: "2026-12-19T06:11:00.000Z",
  ports: [
    { localPort: 14720, remotePort: 4720, label: "Ahrena Code", probe: "outside", holder: null },
  ],
  cloud: { sessionId: "acme", state: "valid", expiresAt: "2100-01-01T00:00:00.000Z" },
  lastError: null,
  actions: { start: true, stop: false, reconnect: true, loginAndStart: false },
  job: null,
  ...overrides,
});

const ssmState = (
  connections: readonly DesktopSsmConnectionView[] = [connection()],
  problem: DesktopSsmState["problem"] = null,
): DesktopSsmState => ({ status: "idle", connections, problem });

const awsState: DesktopAwsState = {
  status: "idle",
  sessions: [
    {
      id: "acme",
      setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
      status: "valid",
      expiresAt: "2100-01-01T00:00:00.000Z",
      profiles: [],
      activeProfile: null,
      problem: null,
    },
  ],
  importable: [],
  flow: null,
  problem: null,
};

const proxyImport = (proxyCommand: string | null): DesktopSsmSshConfigImport => ({
  status: "ok",
  hosts: [],
  issues: [],
  skipped: 0,
  proxyCommand,
});

interface DesktopOptions {
  readonly getState?: () => Promise<DesktopSsmState>;
  readonly control?: (action: DesktopSsmAction) => Promise<DesktopSsmState>;
  readonly importConfig?: () => Promise<DesktopSsmSshConfigImport>;
}

function installDesktop(initial: DesktopSsmState, options: DesktopOptions = {}) {
  const previous = window.desktopBridge;
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  let push: ((value: DesktopSsmState) => void) | undefined;
  const controlSsm = vi.fn(options.control ?? (async () => initial));
  const importSsmSshConfig = vi.fn(options.importConfig ?? (async () => proxyImport(null)));
  const refreshSsmState = vi.fn(async () => initial);
  const bridge: Partial<DesktopBridge> = {
    getAwsState: async () => awsState,
    controlAws: vi.fn(async () => awsState),
    onAwsState: () => () => {},
    getSsmState: options.getState ?? (async () => initial),
    refreshSsmState,
    controlSsm,
    importSsmSshConfig,
    onSsmState: (listener) => {
      push = listener;
      return () => {};
    },
  };
  window.desktopBridge = bridge as DesktopBridge;
  return {
    controlSsm,
    importSsmSshConfig,
    refreshSsmState,
    pushState: (value: DesktopSsmState) => act(async () => push?.(value)),
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
      vi.restoreAllMocks();
    },
  };
}

interface Hooked {
  view: SsmSectionView | null;
  actions: SsmSectionActions | null;
  stopTunnelsOf: ((sessionName: string) => Promise<boolean>) | null;
}

function Probe({ onResult }: { readonly onResult: (result: Hooked) => void }) {
  const aws = useAwsConnections();
  const ssm = useSsmConnections(aws);
  useEffect(() => {
    onResult({ view: ssm.view, actions: ssm.actions, stopTunnelsOf: ssm.stopTunnelsOf });
  });
  return null;
}

const mount = async () => {
  const hooked: Hooked = { view: null, actions: null, stopTunnelsOf: null };
  const screen = await render(<Probe onResult={(result) => Object.assign(hooked, result)} />, {
    locale: "pt-BR",
  });
  return { hooked, screen, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
};

const actionsOf = (hooked: Hooked): SsmSectionActions => {
  if (hooked.actions === null) throw new Error("the hook did not render");
  return hooked.actions;
};

const draft = (overrides: Partial<SsmConnectionDraft> = {}): SsmConnectionDraft => ({
  name: "Workstation",
  kind: "ssh-over-ssm",
  session: "acme",
  region: "sa-east-1",
  machine: "i-0a1b2c3d4e5f67890",
  user: "ubuntu",
  forwards: [{ localPort: "14720", remotePort: "4720", label: "Ahrena Code" }],
  remotePort: "",
  identityFile: null,
  ...overrides,
});

const titles = (toast: { mock: { calls: readonly (readonly unknown[])[] } }): string[] =>
  toast.mock.calls.map(([options]) => (options as { title: string }).title);

describe("useSsmConnections subscription", () => {
  it("draws nothing until the desktop answers, then maps what it published", async () => {
    using desktop = installDesktop(ssmState());
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    expect(mounted.hooked.view?.connections[0]).toMatchObject({
      name: "Workstation",
      state: "down",
    });
    await desktop.pushState(ssmState([connection(), connection({}, { ...config, id: "lab" })]));
    expect(mounted.hooked.view?.connections).toHaveLength(2);
  });

  it("keeps a state the desktop pushed over a read that was still on its way", async () => {
    let answer: (value: DesktopSsmState) => void = () => {};
    using desktop = installDesktop(ssmState(), {
      getState: () => new Promise((resolve) => (answer = resolve)),
    });
    await using mounted = await mount();
    await desktop.pushState(ssmState([connection({ state: "up" })]));
    await act(async () => answer(ssmState([connection({ state: "down" })])));
    expect(mounted.hooked.view?.connections[0]?.state).toBe("up");
  });

  it("draws the unreadable row when the first read fails, once, with a fixed toast", async () => {
    using _desktop = installDesktop(ssmState(), {
      getState: async () => {
        throw new Error("secret-internal-detail");
      },
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.unreadable).toBe(true));
    expect(titles(toast)).toEqual(["Não foi possível acessar o aplicativo desktop."]);
    expect(JSON.stringify(toast.mock.calls)).not.toContain("secret-internal-detail");
  });
});

describe("useSsmConnections actions", () => {
  it.each([
    ["onStart", { action: "start", id: "workstation" }],
    ["onStop", { action: "stop", id: "workstation" }],
    ["onReconnect", { action: "reconnect", id: "workstation" }],
    ["onLoginAndStart", { action: "login-and-start", id: "workstation" }],
    ["onCancelJob", { action: "cancel", id: "workstation" }],
  ] as const)("%s sends the real action", async (name, expected) => {
    using desktop = installDesktop(ssmState());
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    await act(async () => actionsOf(mounted.hooked)[name]("workstation"));
    expect(desktop.controlSsm).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("saves a new connection with save-connection and a config the contract accepts", async () => {
    using desktop = installDesktop(ssmState([]));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    let saved = false;
    await act(async () => {
      saved = await actionsOf(mounted.hooked).onSave({ id: null, draft: draft(), imported: false });
    });
    expect(saved).toBe(true);
    expect(desktop.controlSsm).toHaveBeenCalledExactlyOnceWith({
      action: "save-connection",
      config: {
        id: "workstation",
        label: "Workstation",
        kind: "ssh-over-ssm",
        sessionId: "acme",
        region: "sa-east-1",
        targetId: "i-0a1b2c3d4e5f67890",
        sshUser: "ubuntu",
        forwards: [{ localPort: 14720, remotePort: 4720, label: "Ahrena Code" }],
      },
    });
  });

  it("saves an edit with update-connection under the same id", async () => {
    using desktop = installDesktop(ssmState());
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    await act(async () => {
      await actionsOf(mounted.hooked).onSave({
        id: "workstation",
        draft: draft({ name: "Workstation 2" }),
        imported: false,
      });
    });
    expect(desktop.controlSsm).toHaveBeenCalledExactlyOnceWith({
      action: "update-connection",
      config: expect.objectContaining({ id: "workstation", label: "Workstation 2" }),
    });
  });

  it("does not send a config the contract rejects and keeps the form open", async () => {
    using desktop = installDesktop(ssmState([]));
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    let saved = true;
    await act(async () => {
      saved = await actionsOf(mounted.hooked).onSave({
        id: null,
        draft: draft({ machine: "not-an-instance" }),
        imported: false,
      });
    });
    expect(saved).toBe(false);
    expect(desktop.controlSsm).not.toHaveBeenCalled();
    expect(titles(toast)).toEqual(["Não foi possível salvar a conexão."]);
  });

  it("asks for the ProxyCommand line after saving an imported connection", async () => {
    const line = "ProxyCommand /opt/ahrena/ssm-proxy %h %p acme sa-east-1";
    using desktop = installDesktop(ssmState([]), {
      importConfig: async () => proxyImport(line),
    });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    await act(async () => {
      await actionsOf(mounted.hooked).onSave({ id: null, draft: draft(), imported: true });
    });
    expect(desktop.importSsmSshConfig).toHaveBeenCalledExactlyOnceWith({
      sessionId: "acme",
      region: "sa-east-1",
    });
    await desktop.pushState(ssmState());
    expect(mounted.hooked.view?.connections[0]?.proxyCommandLine).toBe(line);
  });

  it("shows a fixed toast for a refusal and never the desktop's own words", async () => {
    using _desktop = installDesktop(ssmState(), {
      control: async () => ssmState([connection()], "port-conflict"),
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    await act(async () => actionsOf(mounted.hooked).onStart("workstation"));
    expect(titles(toast)).toEqual(["Outra conexão já usa uma dessas portas neste Mac."]);
  });

  it("shows a fixed toast when the call throws, without the error text", async () => {
    using _desktop = installDesktop(ssmState(), {
      control: async () => {
        throw new Error("AccessDenied arn:aws:iam::123456789012:role/internal");
      },
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    await act(async () => actionsOf(mounted.hooked).onStop("workstation"));
    expect(titles(toast)).toEqual(["Não foi possível acessar o aplicativo desktop."]);
    expect(JSON.stringify(toast.mock.calls)).not.toContain("AccessDenied");
    expect(JSON.stringify(toast.mock.calls)).not.toContain("123456789012");
  });

  it("does not put a throwing import's text on screen or in a toast", async () => {
    using _desktop = installDesktop(ssmState(), {
      importConfig: async () => {
        throw new Error("EACCES /home/someone/.ssh/config");
      },
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    await act(async () => actionsOf(mounted.hooked).onOpenImport());
    await vi.waitFor(() => expect(mounted.hooked.view?.importPanel.status).toBe("unreadable"));
    await act(async () => actionsOf(mounted.hooked).onCopyProxyCommand("workstation"));
    await vi.waitFor(() =>
      expect(titles(toast)).toContain("Não foi possível montar a linha do ProxyCommand."),
    );
    expect(JSON.stringify(toast.mock.calls)).not.toContain("EACCES");
    expect(JSON.stringify(mounted.hooked.view)).not.toContain("EACCES");
  });
});

describe("useSsmConnections stopping tunnels of a session", () => {
  const two = [
    connection({ state: "up" }),
    connection({ state: "up" }, { ...config, id: "lab", forwards: [] }),
    connection({ state: "down" }, { ...config, id: "idle", forwards: [] }),
    connection(
      { state: "up", cloud: { sessionId: "other", state: "valid", expiresAt: null } },
      {
        ...config,
        id: "elsewhere",
        sessionId: "other",
        forwards: [],
      },
    ),
  ];

  it("sends stop for each open tunnel of that session, in order, and nothing else", async () => {
    using desktop = installDesktop(ssmState(two));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(4));
    let stopped = false;
    await act(async () => {
      stopped = (await mounted.hooked.stopTunnelsOf?.("acme")) ?? false;
    });
    expect(stopped).toBe(true);
    expect(desktop.controlSsm.mock.calls.map(([action]) => action)).toEqual([
      { action: "stop", id: "workstation" },
      { action: "stop", id: "lab" },
    ]);
  });

  it("stops at the first refusal and reports it", async () => {
    using desktop = installDesktop(ssmState(two), {
      control: async () => ssmState(two, "busy"),
    });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(4));
    let stopped = true;
    await act(async () => {
      stopped = (await mounted.hooked.stopTunnelsOf?.("acme")) ?? true;
    });
    expect(stopped).toBe(false);
    expect(desktop.controlSsm).toHaveBeenCalledOnce();
  });
});

const runningJob = (kind: "start" | "stop" | "reconnect" | "login-and-start") => ({
  kind,
  steps: ["start", "read"] as const,
  step: "start" as const,
  state: "running" as const,
  startedAt: "2026-12-19T06:11:00.000Z",
  endedAt: null,
  stepStartedAt: "2026-12-19T06:11:00.000Z",
  stepTimeoutSeconds: 30,
});

describe("useSsmConnections removing one connection", () => {
  it("sends only remove-connection for that id and leaves its siblings' tunnels up", async () => {
    const siblings = [
      connection({ state: "up" }),
      connection({ state: "up" }, { ...config, id: "lab", forwards: [] }),
    ];
    using desktop = installDesktop(ssmState(siblings));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(2));
    await act(async () => actionsOf(mounted.hooked).onRemove("workstation"));
    expect(desktop.controlSsm.mock.calls.map(([action]) => action)).toEqual([
      { action: "remove-connection", id: "workstation" },
    ]);
  });
});

describe("useSsmConnections stopping what a session still runs", () => {
  const starting = (id: string, kind: "start" | "stop" | "reconnect" | "login-and-start") =>
    connection(
      {
        state: kind === "stop" ? "stopping" : "starting",
        job: runningJob(kind),
        actions: { start: false, stop: false, reconnect: false, loginAndStart: false },
      },
      { ...config, id, forwards: [] },
    );

  it("cancels a start in progress and stops the tunnel that is up, in order", async () => {
    const mixed = [
      connection({ state: "up", actions: { ...connection().actions, stop: true } }),
      starting("booting", "start"),
      starting("coming-back", "reconnect"),
      starting("signing-in", "login-and-start"),
    ];
    using desktop = installDesktop(ssmState(mixed));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(4));
    let stopped = false;
    await act(async () => {
      stopped = (await mounted.hooked.stopTunnelsOf?.("acme")) ?? false;
    });
    expect(stopped).toBe(true);
    expect(desktop.controlSsm.mock.calls.map(([action]) => action)).toEqual([
      { action: "stop", id: "workstation" },
      { action: "cancel", id: "booting" },
      { action: "cancel", id: "coming-back" },
      { action: "cancel", id: "signing-in" },
    ]);
  });

  it("leaves a stop that is already running alone", async () => {
    using desktop = installDesktop(ssmState([starting("leaving", "stop")]));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    let stopped = false;
    await act(async () => {
      stopped = (await mounted.hooked.stopTunnelsOf?.("acme")) ?? false;
    });
    expect(stopped).toBe(true);
    expect(desktop.controlSsm).not.toHaveBeenCalled();
  });

  it("does not count a start in progress as an open tunnel", async () => {
    using _desktop = installDesktop(ssmState([starting("booting", "start")]));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    expect(openTunnelIds(ssmState([starting("booting", "start")]), "acme")).toEqual([]);
  });
});

describe("useSsmConnections clock", () => {
  it("does not ask the desktop to probe on its own: the desktop pushes while a tunnel is live", async () => {
    using _timers = fakeTimers();
    using desktop = installDesktop(ssmState([connection({ state: "up" })]));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(95_000);
    });
    expect(desktop.refreshSsmState).not.toHaveBeenCalled();
  });

  it("still moves the time of a running step every second", async () => {
    using _timers = fakeTimers({ now: Date.parse("2026-12-19T06:11:00.000Z") });
    using _desktop = installDesktop(
      ssmState([connection({ state: "starting", job: runningJob("start") })]),
    );
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    const before = mounted.hooked.view?.connections[0]?.job?.elapsed;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(mounted.hooked.view?.connections[0]?.job?.elapsed).not.toBe(before);
  });
});
