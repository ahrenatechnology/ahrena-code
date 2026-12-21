import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsState,
  type DesktopBridge,
  type DesktopSsmAction,
  type DesktopSsmConnectionConfig,
  type DesktopSsmConnectionView,
  type DesktopSsmMachineSearch,
  type DesktopSsmMachineView,
  type DesktopSsmMachineSearchRequest,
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
  tunnel:
    (overrides.state ?? "down") === "up"
      ? {
          sessionId: cfg.sessionId,
          since: "2026-12-19T06:11:00.000Z",
          ended: false,
          stopFailed: false,
        }
      : null,
  ...overrides,
});

const ssmState = (
  connections: readonly DesktopSsmConnectionView[] = [connection()],
  problem: DesktopSsmState["problem"] = null,
): DesktopSsmState => ({ status: "idle", connections, problem, storeUnreadable: false });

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
  /** Leaves the method out of the bridge, as a desktop build from before the search does. */
  readonly search?: (request: DesktopSsmMachineSearchRequest) => Promise<DesktopSsmMachineSearch>;
  readonly withoutSearch?: boolean;
}

function installDesktop(initial: DesktopSsmState, options: DesktopOptions = {}) {
  const previous = window.desktopBridge;
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  let push: ((value: DesktopSsmState) => void) | undefined;
  const controlSsm = vi.fn(options.control ?? (async () => initial));
  const importSsmSshConfig = vi.fn(options.importConfig ?? (async () => proxyImport(null)));
  const refreshSsmState = vi.fn(async () => initial);
  const searchSsmMachines = vi.fn(
    options.search ?? (async (): Promise<DesktopSsmMachineSearch> => ({ status: "disabled" })),
  );
  const bridge: Partial<DesktopBridge> = {
    ...(options.withoutSearch === true ? {} : { searchSsmMachines }),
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
    searchSsmMachines,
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

describe("useSsmConnections copying the ProxyCommand line", () => {
  const line = "ProxyCommand /opt/ahrena/ssm-proxy %h %p acme sa-east-1";

  it("says the line was copied only once the write has settled", async () => {
    using _desktop = installDesktop(ssmState(), { importConfig: async () => proxyImport(line) });
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    await act(async () => actionsOf(mounted.hooked).onCopyProxyCommand("workstation"));
    await vi.waitFor(() => expect(titles(toast)).toEqual(["Linha copiada"]));
    expect(write).toHaveBeenCalledExactlyOnceWith(line);
  });

  it("says only that it could not copy when the clipboard refuses", async () => {
    using _desktop = installDesktop(ssmState(), { importConfig: async () => proxyImport(line) });
    using _write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new Error("NotAllowedError"));
    using _exec = vi.spyOn(document, "execCommand").mockReturnValue(false);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    await act(async () => actionsOf(mounted.hooked).onCopyProxyCommand("workstation"));
    await vi.waitFor(() => expect(titles(toast)).toEqual(["Não foi possível copiar a linha"]));
    expect(titles(toast)).not.toContain("Linha copiada");
  });
});

describe("useSsmConnections stopping tunnels before the first read settled", () => {
  const up = connection({ state: "up" });
  const pendingThen = (later: () => Promise<DesktopSsmState>) => {
    let calls = 0;
    return vi.fn(() => (++calls === 1 ? new Promise<DesktopSsmState>(() => {}) : later()));
  };

  it("reads the state first and stops what it shows", async () => {
    const getState = pendingThen(async () => ssmState([up]));
    using desktop = installDesktop(ssmState([up]), { getState });
    await using mounted = await mount();
    let stopped = false;
    await act(async () => {
      stopped = (await mounted.hooked.stopTunnelsOf?.("acme")) ?? false;
    });
    expect(stopped).toBe(true);
    expect(getState).toHaveBeenCalledTimes(2);
    expect(desktop.controlSsm.mock.calls.map(([action]) => action)).toEqual([
      { action: "stop", id: "workstation" },
    ]);
  });

  it("refuses to go on, with the unreachable toast, when that read fails", async () => {
    const getState = pendingThen(async () => {
      throw new Error("secret-internal-detail");
    });
    using desktop = installDesktop(ssmState([up]), { getState });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    let stopped = true;
    await act(async () => {
      stopped = (await mounted.hooked.stopTunnelsOf?.("acme")) ?? true;
    });
    expect(stopped).toBe(false);
    expect(desktop.controlSsm).not.toHaveBeenCalled();
    expect(titles(toast)).toEqual(["Não foi possível acessar o aplicativo desktop."]);
    expect(JSON.stringify(toast.mock.calls)).not.toContain("secret-internal-detail");
  });

  it("goes on when the SSM module is disabled", async () => {
    const disabled: DesktopSsmState = {
      status: "disabled",
      connections: [],
      problem: null,
      storeUnreadable: false,
    };
    using desktop = installDesktop(disabled, { getState: pendingThen(async () => disabled) });
    await using mounted = await mount();
    let stopped = false;
    await act(async () => {
      stopped = (await mounted.hooked.stopTunnelsOf?.("acme")) ?? false;
    });
    expect(stopped).toBe(true);
    expect(desktop.controlSsm).not.toHaveBeenCalled();
  });

  it("does not lose the AWS sign-out on a desktop without the SSM bridge methods", async () => {
    using _desktop = installDesktop(ssmState([up]));
    const bridge = window.desktopBridge as Partial<DesktopBridge>;
    delete bridge.getSsmState;
    delete bridge.controlSsm;
    delete bridge.onSsmState;
    await using mounted = await mount();
    let stopped = false;
    await act(async () => {
      stopped = (await mounted.hooked.stopTunnelsOf?.("acme")) ?? false;
    });
    expect(stopped).toBe(true);
  });
});

describe("useSsmConnections stopping tunnels of a session", () => {
  it("stops a tunnel whose process lives although its ports stopped answering", async () => {
    const silent = connection({
      state: "down",
      tunnel: {
        sessionId: "acme",
        since: "2026-12-19T06:11:00.000Z",
        ended: false,
        stopFailed: false,
      },
      lastError: {
        reason: "core-not-answering",
        at: "2026-12-19T07:00:00.000Z",
        exitCode: null,
        holder: null,
        session: null,
      },
      actions: { start: true, stop: true, reconnect: true, loginAndStart: false },
    });
    using desktop = installDesktop(ssmState([silent]));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.connections).toHaveLength(1));
    let stopped = false;
    await act(async () => {
      stopped = (await mounted.hooked.stopTunnelsOf?.("acme")) ?? false;
    });
    expect(stopped).toBe(true);
    expect(desktop.controlSsm.mock.calls.map(([action]) => action)).toEqual([
      { action: "stop", id: "workstation" },
    ]);
  });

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

const machine = (overrides: Partial<DesktopSsmMachineView> = {}): DesktopSsmMachineView => ({
  id: "mj-staging-db",
  label: "Staging DB",
  source: "machines-json",
  port: 15432,
  state: "down",
  since: "2026-12-19T06:11:00.000Z",
  ports: [{ localPort: 15432, remotePort: 15432, label: null, probe: "outside", holder: null }],
  cloud: { sessionId: "acme", state: "valid", expiresAt: "2100-01-01T00:00:00.000Z" },
  lastError: null,
  actions: { start: true, stop: false, reconnect: true, loginAndStart: false },
  job: null,
  ...overrides,
});

const withMachines = (
  machines: readonly DesktopSsmMachineView[],
  connections: readonly DesktopSsmConnectionView[] = [],
  problem: DesktopSsmState["problem"] = null,
): DesktopSsmState => ({ ...ssmState(connections, problem), machines });

describe("useSsmConnections machines", () => {
  it("draws the machines beside the saved connections, and follows what the desktop pushes", async () => {
    using desktop = installDesktop(withMachines([machine()], [connection()]));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.machines).toHaveLength(1));
    expect(mounted.hooked.view?.connections).toHaveLength(1);
    expect(mounted.hooked.view?.machines[0]).toMatchObject({
      id: "mj-staging-db",
      name: "Staging DB",
      origin: "machine",
    });
    await desktop.pushState(withMachines([machine({ state: "up" })]));
    expect(mounted.hooked.view?.machines[0]?.state).toBe("up");
    expect(mounted.hooked.view?.connections).toEqual([]);
  });

  it.each([
    ["onStart", { action: "start", id: "mj-staging-db" }],
    ["onStop", { action: "stop", id: "mj-staging-db" }],
    ["onReconnect", { action: "reconnect", id: "mj-staging-db" }],
    ["onLoginAndStart", { action: "login-and-start", id: "mj-staging-db" }],
    ["onCancelJob", { action: "cancel", id: "mj-staging-db" }],
  ] as const)("%s sends the machine id", async (name, expected) => {
    using desktop = installDesktop(withMachines([machine()]));
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.machines).toHaveLength(1));
    await act(async () => actionsOf(mounted.hooked)[name]("mj-staging-db"));
    expect(desktop.controlSsm).toHaveBeenCalledExactlyOnceWith(expected);
  });

  it("answers a refused stop with the existing fixed toast, never the desktop's words", async () => {
    using _desktop = installDesktop(withMachines([machine({ state: "up" })]), {
      control: async () => withMachines([machine({ state: "up" })], [], "not-allowed"),
    });
    const toast = vi.spyOn(toastManager, "add");
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.machines).toHaveLength(1));
    await act(async () => actionsOf(mounted.hooked).onStop("mj-staging-db"));
    expect(titles(toast)).toEqual(["Essa ação não está disponível para esta conexão agora."]);
  });

  it("moves the time of a machine's running step every second", async () => {
    using _timers = fakeTimers({ now: Date.parse("2026-12-19T06:11:00.000Z") });
    using _desktop = installDesktop(
      withMachines([machine({ state: "starting", job: runningJob("start") })]),
    );
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.machines).toHaveLength(1));
    const before = mounted.hooked.view?.machines[0]?.job?.elapsed;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(mounted.hooked.view?.machines[0]?.job?.elapsed).not.toBe(before);
  });

  it("lists in the import panel only the Hosts that are not shown as a machine or saved", async () => {
    const host = (alias: string, targetId: string) => ({
      alias,
      config: {
        id: alias,
        label: alias,
        kind: "ssh-over-ssm" as const,
        sessionId: "acme",
        region: "sa-east-1",
        targetId,
        sshUser: "ubuntu",
        forwards: [],
      },
    });
    using _desktop = installDesktop(
      withMachines(
        [machine({ id: "sc-bastion", label: "bastion", source: "ssh-config" })],
        [connection()],
      ),
      {
        importConfig: async () => ({
          status: "ok",
          hosts: [
            host("bastion", "i-0aaaaaaaaaaaaaaaa"),
            host("other-name", "i-0a1b2c3d4e5f67890"),
            host("fresh", "i-0bbbbbbbbbbbbbbbb"),
          ],
          issues: [],
          skipped: 0,
          proxyCommand: null,
        }),
      },
    );
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.machines).toHaveLength(1));
    await act(async () => actionsOf(mounted.hooked).onOpenImport());
    await vi.waitFor(() => expect(mounted.hooked.view?.importPanel.status).toBe("hosts"));
    expect(
      mounted.hooked.view?.importPanel.status === "hosts"
        ? mounted.hooked.view.importPanel.hosts.map((entry) => entry.alias)
        : [],
    ).toEqual(["fresh"]);
  });
});

describe("useSsmConnections searching machines", () => {
  const found: DesktopSsmMachineSearch = {
    status: "ok",
    machines: [{ id: "i-0a1b2c3d4e5f67890", name: "api", platform: "Linux" }],
    truncated: true,
  };
  const ask = { session: "acme", region: "us-east-2" };

  it("asks the desktop for the session and region of the form, and maps the machines it found", async () => {
    using desktop = installDesktop(ssmState(), { search: async () => found });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view?.canSearchMachines).toBe(true));
    const result = await actionsOf(mounted.hooked).onSearchMachines(ask);
    expect(desktop.searchSsmMachines).toHaveBeenCalledExactlyOnceWith({
      sessionId: "acme",
      region: "us-east-2",
    });
    expect(result).toEqual({
      status: "found",
      machines: [{ id: "i-0a1b2c3d4e5f67890", name: "api", platform: "Linux" }],
      truncated: true,
    });
  });

  it("says none when the region has no online machine", async () => {
    using _desktop = installDesktop(ssmState(), {
      search: async () => ({ status: "ok", machines: [], truncated: false }),
    });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    expect(await actionsOf(mounted.hooked).onSearchMachines(ask)).toEqual({ status: "none" });
  });

  it.each(["expired", "denied", "timed-out", "failed"] as const)(
    "gives the reason %s as the reason and nothing the desktop said",
    async (reason) => {
      using _desktop = installDesktop(ssmState(), {
        search: async () => ({ status: "error", reason }),
      });
      await using mounted = await mount();
      await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
      expect(await actionsOf(mounted.hooked).onSearchMachines(ask)).toEqual({
        status: "failed",
        reason,
      });
    },
  );

  it("fails with the general reason when the desktop is off, the call throws or the session is gone", async () => {
    using _desktop = installDesktop(ssmState(), {
      search: async () => {
        throw new Error("secret-detail");
      },
    });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    const failed = { status: "failed", reason: "failed" };
    expect(await actionsOf(mounted.hooked).onSearchMachines(ask)).toEqual(failed);
    expect(await actionsOf(mounted.hooked).onSearchMachines({ ...ask, session: "gone" })).toEqual(
      failed,
    );
  });

  it("treats a disabled desktop as a general failure", async () => {
    using _desktop = installDesktop(ssmState());
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    expect(await actionsOf(mounted.hooked).onSearchMachines(ask)).toEqual({
      status: "failed",
      reason: "failed",
    });
  });

  it("offers no search on a desktop build that lacks it", async () => {
    using desktop = installDesktop(ssmState(), { withoutSearch: true });
    await using mounted = await mount();
    await vi.waitFor(() => expect(mounted.hooked.view).not.toBeNull());
    expect(mounted.hooked.view?.canSearchMachines).toBe(false);
    expect(await actionsOf(mounted.hooked).onSearchMachines(ask)).toEqual({
      status: "failed",
      reason: "failed",
    });
    expect(desktop.searchSsmMachines).not.toHaveBeenCalled();
  });
});
