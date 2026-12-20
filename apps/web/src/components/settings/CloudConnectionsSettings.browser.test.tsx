import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsAction,
  type DesktopAwsFlow,
  type DesktopAwsSessionEntry,
  type DesktopAwsState,
  type DesktopBridge,
  type DesktopSsmAction,
  type DesktopSsmState,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { __setClientSettingsForTests } from "../../hooks/useSettings";
import { act, render } from "../../../test/render";
import { toastManager } from "../ui/toast";
import { CloudConnectionsSettings } from "./CloudConnectionsSettings";

/** Sets the device-local Labs flag through the settings store the section reads. */
const setCloudConnectionsEnabled = (cloudConnectionsEnabled: boolean) =>
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, cloudConnectionsEnabled });

/** Freezes the clock the countdown reads for one test; only `Date` is replaced. */
const setNow = (ms: number): Disposable => {
  vi.setSystemTime(ms);
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
};

/** The clock the device-code tests run on, and the expiry of a code AWS issued ten minutes earlier. */
const CODE_ISSUED_AT = Date.parse("2026-12-19T14:00:00.000Z");
const CODE_EXPIRES_AT = "2026-12-19T14:10:00.000Z";

const entry = (overrides: Partial<DesktopAwsSessionEntry> = {}): DesktopAwsSessionEntry => ({
  id: "acme",
  setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
  status: "signed-out",
  expiresAt: null,
  profiles: [],
  activeProfile: null,
  problem: null,
  ...overrides,
});

const flow = (overrides: Partial<DesktopAwsFlow> = {}): DesktopAwsFlow => ({
  sessionId: "acme",
  step: "working",
  deviceCode: null,
  accounts: [],
  selectedAccountId: null,
  roles: [],
  ...overrides,
});

const awsState = (overrides: Partial<DesktopAwsState> = {}): DesktopAwsState => ({
  status: "idle",
  sessions: [],
  importable: [],
  flow: null,
  problem: null,
  ...overrides,
});

const signedIn = entry({
  status: "valid",
  expiresAt: "2100-01-01T00:00:00.000Z",
  profiles: [
    { name: "acme-producao / Admin", accountId: "123456789012", roleName: "Admin" },
    { name: "acme-producao / ReadOnly", accountId: "123456789012", roleName: "ReadOnly" },
    { name: "sandbox / Admin", accountId: "210987654321", roleName: "Admin" },
  ],
  activeProfile: { accountId: "123456789012", roleName: "Admin", accountName: "acme-producao" },
});

function installDesktop(
  initial: DesktopAwsState,
  options: { reply?: (action: DesktopAwsAction) => DesktopAwsState; ssm?: DesktopSsmState } = {},
) {
  const previous = window.desktopBridge;
  setCloudConnectionsEnabled(true);
  let push: ((value: DesktopAwsState) => void) | undefined;
  const unsubscribe = vi.fn();
  const controlAws = vi.fn(async (action: DesktopAwsAction) => options.reply?.(action) ?? initial);
  const openExternal = vi.fn(async (_url: string) => true);
  const ssm = options.ssm ?? {
    status: "idle" as const,
    connections: [],
    problem: null,
    storeUnreadable: false,
  };
  const controlSsm = vi.fn(async (_action: DesktopSsmAction) => ssm);
  const bridge: Partial<DesktopBridge> = {
    getSsmState: async () => ssm,
    refreshSsmState: async () => ssm,
    controlSsm,
    onSsmState: () => () => {},
    getAwsState: async () => initial,
    refreshAwsState: async () => initial,
    controlAws,
    openExternal,
    onAwsState: (listener) => {
      push = listener;
      return unsubscribe;
    },
  };
  window.desktopBridge = bridge as DesktopBridge;
  return {
    controlAws,
    controlSsm,
    openExternal,
    unsubscribe,
    pushState: (value: DesktopAwsState) => act(async () => push?.(value)),
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
      __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      vi.restoreAllMocks();
    },
  };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });
const renderSection = () => render(<CloudConnectionsSettings />, { locale: "pt-BR" });

describe("CloudConnectionsSettings availability", () => {
  it("draws nothing when the Labs flag is off", async () => {
    using _desktop = installDesktop(awsState({ sessions: [entry()] }));
    setCloudConnectionsEnabled(false);
    await using screen = await renderSection();
    await expect.element(screen.getByText("acme", { exact: true })).not.toBeInTheDocument();
  });

  it("draws nothing while the desktop reports the AWS module disabled", async () => {
    using _desktop = installDesktop(awsState({ status: "disabled" }));
    await using screen = await renderSection();
    await expect.element(screen.getByText("AWS", { exact: true })).not.toBeInTheDocument();
  });

  it("stops listening to the desktop when the section goes away", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }));
    await using screen = await renderSection();
    await expect.element(screen.getByText("acme", { exact: true })).toBeVisible();
    await screen.unmount();
    expect(desktop.unsubscribe).toHaveBeenCalledOnce();
    await screen[Symbol.asyncDispose]();
  });
});

describe("CloudConnectionsSettings sign-in drives the desktop through its contract", () => {
  it("adds a session named after the start URL and signs it in, in that order", async () => {
    using desktop = installDesktop(awsState());
    await using screen = await renderSection();
    await userEvent.fill(screen.getByLabelText("URL de início"), "https://acme.awsapps.com/start");
    await userEvent.click(page.getByRole("combobox", { name: "Região" }));
    await userEvent.click(page.getByRole("option", { name: "sa-east-1" }));
    await userEvent.click(button("Entrar"));
    await vi.waitFor(() => expect(desktop.controlAws).toHaveBeenCalledTimes(2));
    expect(desktop.controlAws.mock.calls.map(([action]) => action)).toEqual([
      {
        action: "add-session",
        sessionId: "acme",
        startUrl: "https://acme.awsapps.com/start",
        region: "sa-east-1",
      },
      { action: "sign-in", sessionId: "acme" },
    ]);
  });

  it("does not sign in a session the desktop refused to add", async () => {
    using desktop = installDesktop(awsState(), {
      reply: () => awsState({ problem: "session-exists" }),
    });
    const toast = vi.spyOn(toastManager, "add");
    await using screen = await renderSection();
    await userEvent.fill(screen.getByLabelText("URL de início"), "https://acme.awsapps.com/start");
    await userEvent.click(page.getByRole("combobox", { name: "Região" }));
    await userEvent.click(page.getByRole("option", { name: "sa-east-1" }));
    await userEvent.click(button("Entrar"));
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(desktop.controlAws).toHaveBeenCalledOnce();
    expect(toast.mock.calls[0]?.[0]).toMatchObject({
      title: "Já existe uma sessão com esse nome.",
    });
  });

  it("shows the device code from the desktop, opens only its https address and cancels on request", async () => {
    using _clock = setNow(CODE_ISSUED_AT);
    using desktop = installDesktop(awsState({ sessions: [entry()] }));
    await using screen = await renderSection();
    await desktop.pushState(
      awsState({
        status: "signing-in",
        sessions: [entry({ status: "signing-in" })],
        flow: flow({
          step: "device-code",
          deviceCode: {
            userCode: "ABCD-EFGH",
            verificationUri: "https://device.sso.sa-east-1.amazonaws.com/",
            expiresAt: CODE_EXPIRES_AT,
          },
        }),
      }),
    );
    await expect.element(screen.getByText("ABCD-EFGH", { exact: true })).toBeVisible();
    await expect.element(screen.getByText(/O código vale por mais 10:00\./)).toBeVisible();
    await userEvent.click(button("Abrir navegador"));
    expect(desktop.openExternal).toHaveBeenCalledExactlyOnceWith(
      "https://device.sso.sa-east-1.amazonaws.com/",
    );
    await userEvent.click(button("Cancelar"));
    expect(desktop.controlAws).toHaveBeenLastCalledWith({ action: "cancel", sessionId: "acme" });
  });

  it("refuses to open an address that is not https", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }));
    await using _screen = await renderSection();
    await desktop.pushState(
      awsState({
        status: "signing-in",
        sessions: [entry({ status: "signing-in" })],
        flow: flow({
          step: "device-code",
          deviceCode: {
            userCode: "ABCD-EFGH",
            verificationUri: "http://device.example/",
            expiresAt: CODE_EXPIRES_AT,
          },
        }),
      }),
    );
    await userEvent.click(button("Abrir navegador"));
    expect(desktop.openExternal).not.toHaveBeenCalled();
  });

  it("picks the account, then the role, and sends each choice to the desktop", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }));
    await using _screen = await renderSection();
    await desktop.pushState(
      awsState({
        status: "signing-in",
        sessions: [entry({ status: "signing-in" })],
        flow: flow({
          step: "choosing-account",
          accounts: [
            { accountId: "123456789012", accountName: "acme-producao" },
            { accountId: "210987654321", accountName: "acme-sandbox" },
          ],
        }),
      }),
    );
    await userEvent.click(page.getByRole("combobox", { name: "Conta" }));
    await userEvent.click(page.getByRole("option", { name: "acme-producao" }));
    expect(desktop.controlAws).toHaveBeenLastCalledWith({
      action: "select-account",
      sessionId: "acme",
      accountId: "123456789012",
    });
    await desktop.pushState(
      awsState({
        status: "signing-in",
        sessions: [entry({ status: "signing-in" })],
        flow: flow({
          step: "choosing-role",
          accounts: [{ accountId: "123456789012", accountName: "acme-producao" }],
          selectedAccountId: "123456789012",
          roles: ["AdministratorAccess", "ReadOnlyAccess"],
        }),
      }),
    );
    await userEvent.click(page.getByRole("combobox", { name: "Papel" }));
    await userEvent.click(page.getByRole("option", { name: "ReadOnlyAccess" }));
    await userEvent.click(button("Continuar"));
    expect(desktop.controlAws).toHaveBeenLastCalledWith({
      action: "select-role",
      sessionId: "acme",
      accountId: "123456789012",
      roleName: "ReadOnlyAccess",
    });
  });

  it("signs out, removes a session and imports from the AWS config", async () => {
    using desktop = installDesktop(
      awsState({
        sessions: [signedIn],
        importable: [
          {
            name: "corp",
            startUrl: "https://corp.awsapps.com/start",
            region: "eu-west-1",
            profiles: [],
          },
        ],
      }),
    );
    await using _screen = await renderSection();
    await userEvent.click(button("Importar da configuração da AWS"));
    expect(desktop.controlAws).toHaveBeenLastCalledWith({ action: "import" });
    await userEvent.click(button("Mais ações"));
    await userEvent.click(page.getByRole("menuitem", { name: "Sair" }));
    expect(desktop.controlAws).toHaveBeenLastCalledWith({ action: "sign-out", sessionId: "acme" });
    await userEvent.click(button("Mais ações"));
    await userEvent.click(page.getByRole("menuitem", { name: "Remover sessão" }));
    expect(desktop.controlAws).toHaveBeenLastCalledWith({
      action: "remove-session",
      sessionId: "acme",
    });
  });
});

describe("CloudConnectionsSettings change account or role", () => {
  it("offers the pairs the session knows and sends the choice without signing in again", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn] }));
    await using _screen = await renderSection();
    await userEvent.click(button("Mais ações"));
    await userEvent.click(page.getByRole("menuitem", { name: "Trocar conta ou papel" }));
    expect(desktop.controlAws).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("combobox", { name: "Conta" }));
    await userEvent.click(page.getByRole("option", { name: "sandbox" }));
    expect(desktop.controlAws).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("combobox", { name: "Papel" }));
    await userEvent.click(page.getByRole("option", { name: "Admin" }));
    await userEvent.click(button("Continuar"));
    expect(desktop.controlAws).toHaveBeenCalledExactlyOnceWith({
      action: "select-role",
      sessionId: "acme",
      accountId: "210987654321",
      roleName: "Admin",
    });
  });

  it("goes back to the row without a call when it is cancelled", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn] }));
    await using screen = await renderSection();
    await userEvent.click(button("Mais ações"));
    await userEvent.click(page.getByRole("menuitem", { name: "Trocar conta ou papel" }));
    await userEvent.click(button("Cancelar"));
    await expect.element(screen.getByText("Válida", { exact: true })).toBeVisible();
    expect(desktop.controlAws).not.toHaveBeenCalled();
  });
});

describe("CloudConnectionsSettings states from the desktop", () => {
  it("says the sign-in is not saved when the OS cannot store it, and has no accessibility violation", async () => {
    using _desktop = installDesktop(
      awsState({
        sessions: [
          entry({
            status: "storage-unavailable",
            problem: "storage-unavailable",
            expiresAt: "2100-01-01T00:00:00.000Z",
            activeProfile: { accountId: "123456789012", roleName: "Admin" },
          }),
        ],
      }),
    );
    await using screen = await renderSection();
    await expect.element(screen.getByText("Não salva", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText("Não foi possível guardar a sessão com segurança neste Mac"))
      .toBeVisible();
    await expect.element(screen.getByText("123456789012 · Admin")).toBeVisible();
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it("names a sign-in the desktop could not finish, without any detail of why", async () => {
    using _desktop = installDesktop(awsState({ sessions: [entry({ problem: "failed" })] }));
    await using screen = await renderSection();
    await expect.element(screen.getByText("O login não foi concluído")).toBeVisible();
    await expect.element(button("Gerar novo código")).toBeVisible();
  });
});

describe("CloudConnectionsSettings when the desktop call fails", () => {
  const detail = "AccessDeniedException: arn:aws:iam::123456789012:role/Secret token=abc123";

  it("tells the person the desktop is unreachable and nothing of the failure's own text", async () => {
    using desktop = installDesktop(awsState({ sessions: [entry()] }), {
      reply: () => {
        throw new Error(detail);
      },
    });
    const toast = vi.spyOn(toastManager, "add");
    await using screen = await renderSection();
    await userEvent.click(button("Entrar"));
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(desktop.controlAws).toHaveBeenCalledOnce();
    expect(toast.mock.calls[0]?.[0]).toMatchObject({
      title: "Não foi possível acessar o aplicativo desktop.",
    });
    expect(JSON.stringify(toast.mock.calls)).not.toContain("AccessDenied");
    expect(JSON.stringify(toast.mock.calls)).not.toContain("abc123");
    expect(screen.container.textContent).not.toContain("abc123");
  });

  it("tells the person the desktop is unreachable when the first read fails", async () => {
    const previous = window.desktopBridge;
    const bridge: Partial<DesktopBridge> = {
      getAwsState: async () => {
        throw new Error(detail);
      },
      refreshAwsState: async () => awsState(),
      controlAws: async () => awsState(),
      onAwsState: () => () => {},
    };
    window.desktopBridge = bridge as DesktopBridge;
    setCloudConnectionsEnabled(true);
    using _restore = {
      [Symbol.dispose]: () => {
        if (previous) window.desktopBridge = previous;
        else delete window.desktopBridge;
        __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
      },
    };
    const toast = vi.spyOn(toastManager, "add");
    await using screen = await renderSection();
    await vi.waitFor(() => expect(toast).toHaveBeenCalled());
    expect(JSON.stringify(toast.mock.calls)).not.toContain("abc123");
    expect(screen.container.textContent).not.toContain("abc123");
  });
});

const upTunnel = (id: string, sessionId: string): DesktopSsmState["connections"][number] => ({
  config: {
    id,
    label: id,
    kind: "port-forward",
    sessionId,
    region: "sa-east-1",
    targetId: "i-0a1b2c3d4e5f67890",
    remotePort: 3000,
  },
  state: "up",
  since: "2026-12-19T06:11:00.000Z",
  ports: [{ localPort: 51000, remotePort: 3000, label: null, probe: "responding", holder: null }],
  cloud: { sessionId, state: "valid", expiresAt: "2100-01-01T00:00:00.000Z" },
  lastError: null,
  actions: { start: false, stop: true, reconnect: true, loginAndStart: false },
  job: null,
  tunnel: { sessionId, since: "2026-12-19T06:11:00.000Z", ended: false, stopFailed: false },
});

const awsRowMenu = () =>
  page.getByRole("row", { name: /^AWS acme/ }).getByRole("button", { name: "Mais ações" });

describe("CloudConnectionsSettings closes the open tunnels of a session first", () => {
  const withTunnels: DesktopSsmState = {
    status: "idle",
    connections: [upTunnel("web", "acme"), upTunnel("api", "acme"), upTunnel("other", "lab")],
    problem: null,
    storeUnreadable: false,
  };

  it("stops each tunnel of the session, then signs out, after the person confirms", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn] }), { ssm: withTunnels });
    await using _screen = await renderSection();
    await userEvent.click(awsRowMenu());
    await userEvent.click(page.getByRole("menuitem", { name: "Sair" }));
    await userEvent.click(button("Sair e fechar túneis"));
    await vi.waitFor(() =>
      expect(desktop.controlAws).toHaveBeenCalledWith({ action: "sign-out", sessionId: "acme" }),
    );
    expect(desktop.controlSsm.mock.calls.map(([action]) => action)).toEqual([
      { action: "stop", id: "web" },
      { action: "stop", id: "api" },
    ]);
    const signOut = desktop.controlAws.mock.calls.findIndex(([a]) => a.action === "sign-out");
    expect(Math.max(...desktop.controlSsm.mock.invocationCallOrder)).toBeLessThan(
      desktop.controlAws.mock.invocationCallOrder[signOut] ?? 0,
    );
  });

  it("stops the tunnels before it removes the session", async () => {
    using desktop = installDesktop(awsState({ sessions: [signedIn] }), { ssm: withTunnels });
    await using _screen = await renderSection();
    await userEvent.click(awsRowMenu());
    await userEvent.click(page.getByRole("menuitem", { name: "Remover sessão" }));
    await vi.waitFor(() =>
      expect(desktop.controlAws).toHaveBeenCalledWith({
        action: "remove-session",
        sessionId: "acme",
      }),
    );
    expect(desktop.controlSsm.mock.calls.map(([action]) => action)).toEqual([
      { action: "stop", id: "web" },
      { action: "stop", id: "api" },
    ]);
  });
});
