import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsAction,
  type DesktopAwsFlow,
  type DesktopAwsSessionEntry,
  type DesktopAwsState,
  type DesktopBridge,
  DesktopVpnProfileId,
  type DesktopVpnAction,
  type DesktopVpnConnection,
  type DesktopVpnState,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { act, render } from "../../../test/render";
import { ConnectionsSettings } from "./ConnectionsSettings";

// Red on purpose until the UI wires the desktop VPN, AWS and SSM modules. Page-level, not a
// scripts/scenarios test: the sections gate on window.desktopBridge, which scenarios cannot supply.
// The VPN and AWS bridges use the real contract types; the SSM bridge is a placeholder (wireframe
// assumption A7) until its desktop module lands.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- page-level test with a placeholder desktop bridge; scenarios cannot supply window.desktopBridge.
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useClientSettings: (select: (settings: unknown) => unknown) =>
    select({
      ...DEFAULT_CLIENT_SETTINGS,
      localVpnIntegrationEnabled: true,
      localVpnEnvironmentBindings: [],
      cloudConnectionsEnabled: true,
    }),
}));

type Push = (state: unknown) => void;
type Placeholder<T = unknown> = () => Promise<T>;
type PlaceholderKeys = "getSsmState" | "refreshSsmState" | "controlSsm" | "onSsmState";

const idleAws: DesktopAwsState = {
  status: "idle",
  sessions: [],
  importable: [],
  flow: null,
  problem: null,
};

const disabledVpn: DesktopVpnState = {
  status: "disabled",
  helper: "unknown",
  profiles: [],
  importRefusal: null,
  problem: null,
  environments: [],
  bindings: [],
};

function installDesktop(input: { vpn?: DesktopVpnState; aws?: DesktopAwsState; ssm?: unknown }) {
  const previous = window.desktopBridge;
  const aws = input.aws ?? idleAws;
  const vpn = input.vpn ?? disabledVpn;
  const push: {
    vpn?: (state: DesktopVpnState) => void;
    aws?: (state: DesktopAwsState) => void;
    ssm?: Push;
  } = {};
  const controlVpn = vi.fn(async (_action: DesktopVpnAction) => vpn);
  const controlAws = vi.fn(async (_action: DesktopAwsAction) => aws);
  const controlSsm = vi.fn(async () => input.ssm);
  const bridge: Omit<Partial<DesktopBridge>, PlaceholderKeys> & {
    getSsmState: Placeholder;
    refreshSsmState: Placeholder;
    controlSsm: typeof controlSsm;
    onSsmState: (listener: Push) => () => void;
  } = {
    getLocalEnvironmentEnabled: () => true,
    getLocalEnvironmentBootstraps: () => [],
    getClientSettings: async () => null,
    getVpnState: async () => vpn,
    refreshVpnState: async () => vpn,
    controlVpn,
    onVpnState: (listener) => {
      push.vpn = listener;
      return () => {};
    },
    getAwsState: async () => aws,
    refreshAwsState: async () => aws,
    controlAws,
    onAwsState: (listener) => {
      push.aws = listener;
      return () => {};
    },
    getSsmState: async () => input.ssm,
    refreshSsmState: async () => input.ssm,
    controlSsm,
    onSsmState: (listener: Push) => {
      push.ssm = listener;
      return () => {};
    },
  };
  // The SSM states and methods are placeholders until its contract layer types them.
  window.desktopBridge = bridge as DesktopBridge;
  return {
    push,
    controlVpn,
    controlAws,
    controlSsm,
    [Symbol.dispose]: () => {
      if (previous) window.desktopBridge = previous;
      else delete window.desktopBridge;
    },
  };
}

const vpnProfileId = DesktopVpnProfileId.make("empresa-prod");
const vpnState = (connection: DesktopVpnConnection): DesktopVpnState => ({
  status: "ready",
  helper: "approved",
  profiles: [
    {
      id: vpnProfileId,
      name: "empresa-prod",
      fileName: "empresa-prod.ovpn",
      importedAt: "2026-12-18T12:00:00.000Z",
      federated: false,
      needsCredentials: true,
      credentials: "ask",
      credentialsStored: false,
      connection,
    },
  ],
  importRefusal: null,
  problem: null,
  environments: [],
  bindings: [],
});

const awsSession: DesktopAwsSessionEntry = {
  id: "acme",
  setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
  status: "signed-out",
  expiresAt: null,
  profiles: [],
  activeProfile: null,
  problem: null,
};
const awsFlow = (flow: Partial<DesktopAwsFlow>): DesktopAwsFlow => ({
  sessionId: "acme",
  step: "working",
  deviceCode: null,
  accounts: [],
  selectedAccountId: null,
  roles: [],
  ...flow,
});
const awsState = (input: {
  session?: Partial<DesktopAwsSessionEntry>;
  flow?: DesktopAwsFlow;
}): DesktopAwsState => ({
  status: input.flow ? "signing-in" : "idle",
  sessions: [{ ...awsSession, ...input.session }],
  importable: [],
  flow: input.flow ?? null,
  problem: null,
});

// These cases are red by design: the wireframe layer lands the scenarios before the screens.
// The state and contract layers of the connections screen turn them green. Remove `.fails` from a case once it
// passes; `it.fails` then turns red, which is the signal.
it("connects an imported VPN profile: credentials, then Conectando, then Conectado with IP and since-time", async () => {
  using desktop = installDesktop({ vpn: vpnState({ phase: "disconnected" }) });
  await using screen = await render(<ConnectionsSettings view="environments" />, {
    locale: "pt-BR",
  });

  // State 4: the imported profile is listed, idle.
  await expect.element(screen.getByText("empresa-prod", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Desconectado", { exact: true })).toBeVisible();

  // Conectar always sends connect; the desktop's prompt opens the dialog (State 5).
  await userEvent.click(screen.getByRole("button", { name: "Conectar", exact: true }));
  expect(desktop.controlVpn).toHaveBeenCalledExactlyOnceWith({
    action: "connect",
    profileId: vpnProfileId,
  });
  await act(async () =>
    desktop.push.vpn?.(
      vpnState({
        phase: "awaiting-input",
        prompt: { kind: "auth", challenge: null, echo: false },
      }),
    ),
  );
  await userEvent.fill(screen.getByLabelText("Nome de usuário"), "maria");
  await userEvent.fill(screen.getByLabelText("Senha"), "not-a-real-password");
  expect(await auditAccessibility(screen.container)).toEqual([]);
  await userEvent.click(
    screen.getByRole("dialog").getByRole("button", { name: "Conectar", exact: true }),
  );
  expect(desktop.controlVpn).toHaveBeenLastCalledWith({
    action: "answer",
    profileId: vpnProfileId,
    username: "maria",
    password: "not-a-real-password",
    remember: false,
  });

  // State 6, then State 7: the desktop pushes the tunnel coming up, then up.
  await act(async () => desktop.push.vpn?.(vpnState({ phase: "connecting" })));
  await expect.element(screen.getByText("Conectando", { exact: true })).toBeVisible();
  await act(async () =>
    desktop.push.vpn?.(
      vpnState({ phase: "connected", ip: "10.8.0.14", since: "2026-12-19T14:02:00.000Z" }),
    ),
  );
  await expect.element(screen.getByText("Conectado", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(/IP 10\.8\.0\.14 · conectado desde as/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Desconectar", exact: true }))
    .toBeVisible();
  expect(await auditAccessibility(screen.container)).toEqual([]);
});

it("signs an expired AWS session in again with the device code, then shows CONTA E PAPEL and the expiry", async () => {
  using desktop = installDesktop({
    aws: awsState({ session: { status: "expired", expiresAt: "2026-12-19T12:15:00.000Z" } }),
  });
  await using screen = await render(<ConnectionsSettings view="environments" />, {
    locale: "pt-BR",
  });

  // State 18: the session is listed as expired, with its one next step.
  await expect.element(screen.getByText("acme", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Expirada", { exact: true })).toBeVisible();
  expect(await auditAccessibility(screen.container)).toEqual([]);

  // State 15: Entrar starts the sign-in; the row waits with the device code.
  await userEvent.click(screen.getByRole("button", { name: "Entrar", exact: true }));
  expect(desktop.controlAws).toHaveBeenCalledOnce();
  expect(desktop.controlAws).toHaveBeenCalledWith({ action: "sign-in", sessionId: "acme" });
  await act(async () =>
    desktop.push.aws?.(
      awsState({
        session: { status: "signing-in" },
        flow: awsFlow({
          step: "device-code",
          deviceCode: {
            userCode: "ABCD-EFGH",
            verificationUri: "https://device.sso.sa-east-1.amazonaws.com/",
            expiresAt: "2100-01-01T00:00:00.000Z",
          },
        }),
      }),
    ),
  );
  await expect.element(screen.getByText("Aguardando você", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("ABCD-EFGH", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Copiar código", exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Abrir navegador", exact: true }))
    .toBeVisible();

  // State 16: after the browser step, the account and role are picked from what AWS lists.
  await act(async () =>
    desktop.push.aws?.(
      awsState({
        session: { status: "signing-in" },
        flow: awsFlow({
          step: "choosing-role",
          accounts: [{ accountId: "123456789012", accountName: "acme-producao" }],
          selectedAccountId: "123456789012",
          roles: ["AdministratorAccess", "ReadOnlyAccess"],
        }),
      }),
    ),
  );
  await expect
    .element(screen.getByRole("button", { name: "Continuar", exact: true }))
    .toBeVisible();

  // State 17: signed in, with the account and role in use and when the session expires.
  await act(async () =>
    desktop.push.aws?.(
      awsState({
        session: {
          status: "valid",
          expiresAt: "2026-12-19T22:02:00.000Z",
          profiles: [],
          activeProfile: {
            accountId: "123456789012",
            roleName: "AdministratorAccess",
            accountName: "acme-producao",
          },
        },
      }),
    ),
  );
  await expect.element(screen.getByText("CONTA E PAPEL", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Válida", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("acme-producao · AdministratorAccess")).toBeVisible();
  await expect.element(screen.getByText(/expira às/)).toBeVisible();
  expect(await auditAccessibility(screen.container)).toEqual([]);
});

const ssmConnection = (row: Record<string, unknown>) => ({
  status: "available",
  connections: [
    {
      id: "workstation",
      name: "Workstation",
      kind: "ssh-over-ssm",
      session: "acme",
      region: "sa-east-1",
      machine: "i-0a1b2c3d4e5f67890",
      user: "ubuntu",
      forwards: [
        { localPort: 14720, remotePort: 4720, label: "Ahrena Code" },
        { localPort: 13000, remotePort: 3000, label: "catalogo" },
      ],
      since: "2026-12-19T06:11:00.000Z",
      job: null,
      lastError: null,
      ...row,
    },
  ],
});
const ssmPorts = (state: "up" | "down") => [
  { localPort: 14720, remotePort: 4720, state },
  { localPort: 13000, remotePort: 3000, state },
];

it.fails("shows SSO expirado and the main action for a down SSM connection, then Conectada with its forwarded ports after sign-in and start", async () => {
  using desktop = installDesktop({
    aws: awsState({ session: { status: "expired", expiresAt: "2026-12-19T06:10:00.000Z" } }),
    ssm: ssmConnection({
      state: "down",
      ports: ssmPorts("down"),
      cloud: { session: "acme", state: "expired", expiresAt: "2026-12-19T06:10:00.000Z" },
      lastError: { reason: "sso-expired", at: "2026-12-19T06:11:00.000Z", exitCode: null },
      actions: { start: true, stop: false, reconnect: true, loginAndStart: true },
    }),
  });
  await using screen = await render(<ConnectionsSettings view="environments" />, {
    locale: "pt-BR",
  });

  // State 24: the connection is down for the expired session, with the reason and the one main action.
  await expect.element(screen.getByText("Workstation", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Sem conexão", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(/SSO expirado/)).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Entrar na AWS e subir o túnel", exact: true }))
    .toBeVisible();

  // State 26b: the main action asks the desktop for the sign-in followed by the start, and nothing else.
  await userEvent.click(
    screen.getByRole("button", { name: "Entrar na AWS e subir o túnel", exact: true }),
  );
  expect(desktop.controlSsm).toHaveBeenCalledOnce();
  expect(JSON.stringify(desktop.controlSsm.mock.calls[0])).toContain("workstation");
  expect(JSON.stringify(desktop.controlSsm.mock.calls[0])).toContain("login-and-start");
  await act(async () =>
    desktop.push.ssm?.(
      ssmConnection({
        state: "starting",
        ports: ssmPorts("down"),
        job: { kind: "login-and-start", step: "login", state: "running" },
      }),
    ),
  );
  await expect.element(screen.getByText("Entrando na AWS…", { exact: true })).toBeVisible();

  // State 23: after the sign-in and the start the connection is up and lists its forwarded ports.
  await act(async () =>
    desktop.push.aws?.(
      awsState({
        session: {
          status: "valid",
          expiresAt: "2026-12-19T22:02:00.000Z",
          profiles: [],
          activeProfile: { accountId: "123456789012", roleName: "AdministratorAccess" },
        },
      }),
    ),
  );
  await act(async () =>
    desktop.push.ssm?.(
      ssmConnection({
        state: "up",
        ports: ssmPorts("up"),
        cloud: { session: "acme", state: "valid", expiresAt: "2026-12-19T22:02:00.000Z" },
        actions: { start: false, stop: true, reconnect: true, loginAndStart: false },
      }),
    ),
  );
  await expect.element(screen.getByText("Conectada", { exact: true })).toBeVisible();
  await expect.element(screen.getByText(/túnel no ar há .* · 2 portas/)).toBeVisible();
  await expect.element(screen.getByRole("row", { name: /14720.*4720.*Respondendo/ })).toBeVisible();
  await expect.element(screen.getByRole("row", { name: /13000.*3000.*Respondendo/ })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Parar o túnel", exact: true }))
    .toBeVisible();
});
