import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsAction,
  type DesktopAwsFlow,
  type DesktopAwsSessionEntry,
  type DesktopAwsState,
  type DesktopBridge,
  type DesktopSsmAction,
  type DesktopSsmConnectionConfig,
  type DesktopSsmConnectionView,
  type DesktopSsmMachineSearch,
  type DesktopSsmMachineSearchRequest,
  type DesktopSsmState,
  DesktopVpnProfileId,
  type DesktopVpnAction,
  type DesktopVpnConnection,
  type DesktopVpnState,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { formatShortTimestamp } from "../../timestampFormat";
import { auditAccessibility } from "../../../test/axe";
import { act, render } from "../../../test/render";
import { ConnectionsSettings } from "./ConnectionsSettings";

// Page-level, not a scripts/scenarios test: the sections gate on window.desktopBridge, which
// scenarios cannot supply. The VPN, AWS and SSM bridges use the real contract types.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- page-level test with a stand-in desktop bridge; scenarios cannot supply window.desktopBridge.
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

const idleAws: DesktopAwsState = {
  status: "idle",
  sessions: [],
  outOfScope: [],
  flow: null,
  problem: null,
};

const idleSsm: DesktopSsmState = {
  status: "idle",
  connections: [],
  problem: null,
  storeUnreadable: false,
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

function installDesktop(input: {
  vpn?: DesktopVpnState;
  aws?: DesktopAwsState;
  ssm?: DesktopSsmState;
  searchMachines?: (request: DesktopSsmMachineSearchRequest) => Promise<DesktopSsmMachineSearch>;
}) {
  const previous = window.desktopBridge;
  const aws = input.aws ?? idleAws;
  const vpn = input.vpn ?? disabledVpn;
  const push: {
    vpn?: (state: DesktopVpnState) => void;
    aws?: (state: DesktopAwsState) => void;
    ssm?: (state: DesktopSsmState) => void;
  } = {};
  const controlVpn = vi.fn(async (_action: DesktopVpnAction) => vpn);
  const controlAws = vi.fn(async (_action: DesktopAwsAction) => aws);
  const ssm = input.ssm ?? idleSsm;
  const controlSsm = vi.fn(async (_action: DesktopSsmAction) => ssm);
  const searchSsmMachines = vi.fn(
    input.searchMachines ??
      (async (): Promise<DesktopSsmMachineSearch> => ({ status: "disabled" })),
  );
  const bridge: Partial<DesktopBridge> = {
    searchSsmMachines,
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
    getSsmState: async () => ssm,
    refreshSsmState: async () => ssm,
    controlSsm,
    onSsmState: (listener) => {
      push.ssm = listener;
      return () => {};
    },
  };
  window.desktopBridge = bridge as DesktopBridge;
  return {
    push,
    controlVpn,
    controlAws,
    controlSsm,
    searchSsmMachines,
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
  ...flow,
});
const awsState = (input: {
  session?: Partial<DesktopAwsSessionEntry>;
  flow?: DesktopAwsFlow;
}): DesktopAwsState => ({
  status: input.flow ? "signing-in" : "idle",
  sessions: [{ ...awsSession, ...input.session }],
  outOfScope: [],
  flow: input.flow ?? null,
  problem: null,
});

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

it("signs an expired AWS session in again with the device code, then shows CONTA E PAPEL", async () => {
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
  await userEvent.click(screen.getByRole("button", { name: "Entrar de novo", exact: true }));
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
            verificationUri: "https://us-east-2.signin.aws/platform/authorize",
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

  // State 17: signed in, with the account and role in use.
  await act(async () =>
    desktop.push.aws?.(
      awsState({
        session: {
          status: "valid",
          expiresAt: "2099-12-19T22:02:00.000Z",
          profiles: [],
          activeProfile: { accountId: "123456789012", roleName: "AdministratorAccess" },
        },
      }),
    ),
  );
  await expect.element(screen.getByText("CONTA E PAPEL", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Válida", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("123456789012 · AdministratorAccess")).toBeVisible();
  expect(await auditAccessibility(screen.container)).toEqual([]);
});

const setNow = (instant: Date): Disposable => {
  vi.setSystemTime(instant);
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
};

const ssmConfig: DesktopSsmConnectionConfig = {
  id: "workstation",
  label: "Workstation",
  kind: "ssh-over-ssm",
  sessionId: "acme",
  region: "sa-east-1",
  targetId: "i-0a1b2c3d4e5f67890",
  sshUser: "ubuntu",
  forwards: [
    { localPort: 14720, remotePort: 4720, label: "Ahrena Code" },
    { localPort: 13000, remotePort: 3000, label: "catalogo" },
  ],
};
const ssmPorts = (probe: "responding" | "outside"): DesktopSsmConnectionView["ports"] => [
  { localPort: 14720, remotePort: 4720, label: "Ahrena Code", probe, holder: null },
  { localPort: 13000, remotePort: 3000, label: "catalogo", probe, holder: null },
];
const ssmState = (row: Partial<DesktopSsmConnectionView>): DesktopSsmState => ({
  status: "idle",
  connections: [
    {
      config: ssmConfig,
      state: "down",
      since: "2026-12-19T06:11:00.000Z",
      ports: ssmPorts("outside"),
      cloud: { sessionId: "acme", state: "expired", expiresAt: null },
      lastError: null,
      actions: { start: false, stop: false, reconnect: false, loginAndStart: false },
      job: null,
      tunnel: null,
      ...row,
    },
  ],
  problem: null,
  storeUnreadable: false,
});

it("#810/AC-4 states the expired login found by the probe with one action, then Conectada with its forwarded ports after sign-in and start", async () => {
  using _clock = setNow(new Date("2026-12-19T06:12:00.000Z"));
  using desktop = installDesktop({
    aws: awsState({ session: { status: "expired", expiresAt: "2026-12-19T06:10:00.000Z" } }),
    ssm: ssmState({
      lastError: {
        reason: "sso-expired",
        at: "2026-12-19T06:11:00.000Z",
        exitCode: null,
        holder: null,
        session: null,
      },
      actions: { start: true, stop: false, reconnect: true, loginAndStart: true },
    }),
  });
  await using screen = await render(<ConnectionsSettings view="environments" />, {
    locale: "pt-BR",
  });

  // State 24: the connection is down for the expired session, with the reason and the one main action.
  await expect.element(screen.getByText("Workstation", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Sem conexão", { exact: true })).toBeVisible();
  const expiredAt = formatShortTimestamp("2026-12-19T06:10:00.000Z", "locale");
  await expect
    .element(screen.getByText(`Login da AWS expirou às ${expiredAt}`, { exact: true }))
    .toBeVisible();
  await expect
    .element(
      screen.getByRole("alert").getByRole("button", { name: "Entrar e reconectar", exact: true }),
    )
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Só entrar", exact: true }))
    .not.toBeInTheDocument();
  expect(await auditAccessibility(screen.container)).toEqual([]);

  // State 26b: the main action asks the desktop for the sign-in followed by the start, and nothing else.
  await userEvent.click(screen.getByRole("button", { name: "Entrar e reconectar", exact: true }));
  expect(desktop.controlSsm).toHaveBeenCalledExactlyOnceWith({
    action: "login-and-start",
    id: "workstation",
  });
  await act(async () =>
    desktop.push.ssm?.(
      ssmState({
        state: "starting",
        job: {
          kind: "login-and-start",
          steps: ["login", "start"],
          step: "login",
          state: "running",
          startedAt: "2026-12-19T06:11:00.000Z",
          endedAt: null,
          stepStartedAt: "2026-12-19T06:11:00.000Z",
          stepTimeoutSeconds: null,
        },
      }),
    ),
  );
  await expect.element(screen.getByText("Entrando na AWS…", { exact: true })).toBeVisible();
  expect(await auditAccessibility(screen.container)).toEqual([]);

  // State 23: after the sign-in and the start the connection is up and lists its forwarded ports.
  await act(async () =>
    desktop.push.aws?.(
      awsState({
        session: {
          status: "valid",
          expiresAt: "2099-12-19T22:02:00.000Z",
          profiles: [],
          activeProfile: { accountId: "123456789012", roleName: "AdministratorAccess" },
        },
      }),
    ),
  );
  await act(async () =>
    desktop.push.ssm?.(
      ssmState({
        state: "up",
        tunnel: {
          sessionId: "acme",
          since: "2026-12-19T06:11:00.000Z",
          ended: false,
          stopFailed: false,
        },
        ports: ssmPorts("responding"),
        cloud: { sessionId: "acme", state: "valid", expiresAt: "2099-12-19T22:02:00.000Z" },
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

  expect(await auditAccessibility(screen.container)).toEqual([]);
});

const today = (hours: number, minutes: number) => new Date(2026, 11, 26, hours, minutes);
const readAt = (instant: Date) => formatShortTimestamp(instant.toISOString(), "locale");
const SESSION_END = today(8, 9);
const startingJob: DesktopSsmConnectionView["job"] = {
  kind: "start",
  steps: ["start", "read"],
  step: "start",
  state: "running",
  startedAt: today(7, 0).toISOString(),
  endedAt: null,
  stepStartedAt: today(7, 0).toISOString(),
  stepTimeoutSeconds: 180,
};

it.each([
  {
    title: "#810/AC-1 #810/AC-2 an expired session",
    now: today(9, 0),
    entry: { status: "expired", problem: null },
    cloud: "expired",
    word: "Expirada",
    phrase: "expirou às",
  },
  {
    title: "#810/AC-1 #810/AC-3 an expiring session",
    now: today(7, 58),
    entry: { status: "valid", problem: null },
    cloud: "expiring",
    word: "Expirando",
    phrase: "expira às",
  },
  {
    title: "#810/AC-2 #810/AC-3 a failed check",
    now: today(7, 30),
    entry: { status: "signed-out", problem: "unreachable" },
    cloud: "unknown",
    word: "Falha na verificação",
    phrase: "última expiração conhecida",
  },
] as const)(
  "$title reads the same word and time on the card, the starting band and the IAM row",
  async ({ now, entry, cloud, word, phrase }) => {
    using _clock = setNow(now);
    const expiresAt = SESSION_END.toISOString();
    const view: Partial<DesktopSsmConnectionView> = {
      cloud: { sessionId: "acme", state: cloud, expiresAt },
    };
    using desktop = installDesktop({
      aws: awsState({ session: { ...entry, expiresAt } }),
      ssm: ssmState({ ...view, state: "stopped" }),
    });
    await using screen = await render(<ConnectionsSettings view="environments" />, {
      locale: "pt-BR",
    });
    const time = `${phrase} ${readAt(SESSION_END)}`;

    const row = screen.getByRole("row", { name: /Este Mac.*acme/ });
    await expect.element(row).toMatchTextContent(word);
    await expect.element(row).toMatchTextContent(time);
    await expect.element(screen.getByText(`acme · ${time}`, { exact: true })).toBeVisible();
    expect(screen.getByText(word, { exact: true }).elements()).toHaveLength(2);
    expect(screen.getByText("Válida", { exact: true }).elements()).toHaveLength(0);
    expect(screen.getByText("Sem sessão", { exact: true }).elements()).toHaveLength(0);

    await act(async () =>
      desktop.push.ssm?.(ssmState({ ...view, state: "starting", job: startingJob })),
    );
    await expect
      .element(screen.getByText(`Sessão AWS: ${word} · ${time}`, { exact: true }))
      .toBeVisible();
    expect(await auditAccessibility(screen.container)).toEqual([]);
  },
);

it("#810/AC-4 states the expired login the tunnel output reported, although the probe still says valid", async () => {
  using _clock = setNow(today(9, 0));
  const cachedEnd = today(12, 0);
  using desktop = installDesktop({
    aws: awsState({ session: { status: "valid", expiresAt: cachedEnd.toISOString() } }),
    ssm: ssmState({
      state: "failing",
      cloud: { sessionId: "acme", state: "valid", expiresAt: cachedEnd.toISOString() },
      lastError: {
        reason: "sso-expired",
        at: today(8, 59).toISOString(),
        exitCode: 255,
        holder: null,
        session: null,
      },
      actions: { start: true, stop: false, reconnect: true, loginAndStart: true },
    }),
  });
  await using screen = await render(<ConnectionsSettings view="environments" />, {
    locale: "pt-BR",
  });

  await expect.element(screen.getByText("Login da AWS expirou", { exact: true })).toBeVisible();
  const time = `última expiração conhecida ${readAt(cachedEnd)}`;
  await expect.element(screen.getByText(`acme · ${time}`, { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("row", { name: /Este Mac.*acme/ }))
    .toMatchTextContent("Expirada");
  expect(screen.getByText("Válida", { exact: true }).elements()).toHaveLength(0);
  expect(
    screen.getByRole("button", { name: "Entrar na AWS e subir o túnel", exact: true }).elements(),
  ).toHaveLength(0);

  await userEvent.click(
    screen.getByRole("alert").getByRole("button", { name: "Entrar e reconectar", exact: true }),
  );
  expect(desktop.controlSsm).toHaveBeenCalledExactlyOnceWith({
    action: "login-and-start",
    id: "workstation",
  });
});

it.each([
  {
    title: "a ProxyCommand failure with its own cause and next step",
    reason: "proxy-command-failed",
    exitCode: 255,
    cause: "Túnel fora · o ProxyCommand do SSH falhou.",
    nextStep:
      "O comando que abre o caminho pela AWS (ProxyCommand) terminou com erro antes de a conexão SSH começar. Veja as linhas abaixo e tente de novo; se repetir, rode o comando de subir no Terminal.",
    exitCodeTexts: 0,
    outputTail: [
      "<host> is not reachable through the session",
      "kex_exchange_identification: Connection closed by remote host",
    ],
  },
  {
    title: "an unmatched exit code with no known reason",
    reason: "exit-code",
    exitCode: 1,
    cause: "O comando saiu com o código 1.",
    nextStep: "Nenhum motivo conhecido apareceu. Os detalhes ficam no Diagnóstico.",
    exitCodeTexts: 1,
    outputTail: ["<user>@<host>: opening the tunnel", "the start script stopped early"],
  },
] as const)(
  "#771/AC-2 states $title above the last lines of the output",
  async ({ reason, exitCode, cause, nextStep, exitCodeTexts, outputTail }) => {
    const cloud = {
      sessionId: "acme",
      state: "valid",
      expiresAt: "2099-12-19T22:02:00.000Z",
    } as const;
    using _desktop = installDesktop({
      aws: awsState({ session: { status: "valid", expiresAt: cloud.expiresAt } }),
      ssm: ssmState({
        state: "failing",
        cloud,
        lastError: {
          reason,
          at: "2026-12-19T06:11:00.000Z",
          exitCode,
          holder: null,
          session: null,
          outputTail: [...outputTail],
        },
        actions: { start: true, stop: false, reconnect: true, loginAndStart: false },
      }),
    });
    await using screen = await render(<ConnectionsSettings view="environments" />, {
      locale: "pt-BR",
    });

    await expect.element(screen.getByText(cause, { exact: true })).toBeVisible();
    await expect.element(screen.getByText(nextStep, { exact: true })).toBeVisible();
    expect(screen.getByText(/O comando saiu com o código/).elements()).toHaveLength(exitCodeTexts);
    await expect
      .element(screen.getByText("Últimas linhas da saída", { exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("alert"))
      .toMatchTextContent(new RegExp(outputTail.join("\\s*")));
    await expect
      .element(
        screen.getByRole("alert").getByRole("button", { name: "Tentar novamente", exact: true }),
      )
      .toBeVisible();
    expect(await auditAccessibility(screen.container)).toEqual([]);
  },
);

it("searches the online machines of a signed-in session in the add form, fills Máquina from the pick, and saves with typing still possible", async () => {
  using desktop = installDesktop({
    aws: awsState({
      session: { status: "valid", expiresAt: "2099-12-19T22:02:00.000Z" },
    }),
    searchMachines: async () => ({
      status: "ok",
      machines: [{ id: "i-0a1b2c3d4e5f67890", name: "api", platform: "Linux" }],
      truncated: false,
    }),
  });
  await using screen = await render(<ConnectionsSettings view="environments" />, {
    locale: "pt-BR",
  });

  // State 35: the form opens with the search beside Máquina, and nothing is searched yet.
  await userEvent.click(screen.getByRole("button", { name: "Adicionar conexão", exact: true }));
  await userEvent.fill(screen.getByLabelText("Nome", { exact: true }), "Workstation");
  await userEvent.click(screen.getByRole("combobox", { name: "Sessão da AWS" }));
  await userEvent.click(screen.getByRole("option", { name: "acme", exact: true }));
  expect(desktop.searchSsmMachines).not.toHaveBeenCalled();

  // State 36: the search asks for the session and region of the form, and lists what is online.
  await userEvent.click(screen.getByRole("button", { name: "Buscar máquinas", exact: true }));
  expect(desktop.searchSsmMachines).toHaveBeenCalledExactlyOnceWith({
    sessionId: "acme",
    region: "sa-east-1",
  });
  await userEvent.click(screen.getByRole("combobox", { name: "Máquinas encontradas" }));
  await expect
    .element(screen.getByRole("option", { name: /api.*i-0a1b2c3d4e5f67890 · Linux · Online/ }))
    .toBeVisible();
  expect(await auditAccessibility(screen.container)).toEqual([]);

  // Picking one fills Máquina, and the connection is saved with that id.
  await userEvent.click(screen.getByRole("option", { name: /api/ }));
  await expect
    .element(screen.getByLabelText("Máquina", { exact: true }))
    .toHaveValue("i-0a1b2c3d4e5f67890");
  await userEvent.fill(screen.getByLabelText("Usuário SSH", { exact: true }), "ubuntu");
  await userEvent.click(screen.getByRole("button", { name: "Adicionar porta", exact: true }));
  await userEvent.fill(screen.getByLabelText("No Mac"), "14720");
  await userEvent.fill(screen.getByLabelText("Na máquina", { exact: true }), "4720");
  await userEvent.click(screen.getByRole("button", { name: "Salvar", exact: true }));
  expect(desktop.controlSsm).toHaveBeenCalledExactlyOnceWith({
    action: "save-connection",
    config: expect.objectContaining({ targetId: "i-0a1b2c3d4e5f67890", sessionId: "acme" }),
  });
});

it("#1306/AC-1 shows the port the server moved to, with both ports, and nothing without a move", async () => {
  using _clock = setNow(new Date("2026-12-19T06:12:00.000Z"));
  const moved = ssmState({
    serverPortMove: { from: 3773, to: 3780 },
    cloud: { sessionId: "acme", state: "valid", expiresAt: "2099-12-19T22:02:00.000Z" },
    actions: { start: true, stop: false, reconnect: false, loginAndStart: false },
  });
  using desktop = installDesktop({
    aws: awsState({ session: { status: "valid", expiresAt: "2099-12-19T22:02:00.000Z" } }),
    ssm: moved,
  });
  await using screen = await render(<ConnectionsSettings view="environments" />, {
    locale: "pt-BR",
  });

  await expect
    .element(screen.getByText("O servidor mudou da porta 3773 para a 3780", { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByText("Aponte o encaminhamento para a porta 3780.", { exact: true }))
    .toBeVisible();
  expect(await auditAccessibility(screen.container)).toEqual([]);

  const { serverPortMove: _move, ...unmoved } = moved.connections[0]!;
  await act(async () => desktop.push.ssm?.({ ...moved, connections: [unmoved] }));
  await expect
    .element(screen.getByText("O servidor mudou da porta 3773 para a 3780", { exact: true }))
    .not.toBeInTheDocument();
});
