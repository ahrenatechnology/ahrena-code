import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { act, render } from "../../../test/render";
import type {
  SsmConnectionView,
  SsmMachineSearchView,
  SsmReason,
  SsmSectionActions,
  SsmSectionView,
  SsmSessionCell,
} from "./connectionsView";
import { SsmSettingsSection } from "./SsmSettingsSection";

const ports: SsmConnectionView["ports"] = [
  { localPort: 14720, remotePort: 4720, label: "Ahrena Code da Workstation", state: "responding" },
  { localPort: 13000, remotePort: 3000, label: "catálogo", state: "responding" },
  { localPort: 15173, remotePort: 5173, label: "front-end", state: "nothing-listening" },
  { localPort: 18080, remotePort: 8080, label: "métricas", state: "responding" },
];
const outside = ports.map((port) => ({ ...port, state: "outside-tunnel" as const }));
const validSession: SsmSessionCell = {
  state: "valid",
  name: "acme",
  time: { phrase: "expires", atTime: "22:02" },
};
const expiredSession: SsmSessionCell = {
  state: "expired",
  name: "acme",
  time: { phrase: "expired", atTime: "03:10" },
};

/** The wireframe's table of actions: what the desktop allows, with "Subir o túnel" kept for a session that needs no sign-in. */
const actionsFor = (
  state: SsmConnectionView["state"],
  session: SsmSessionCell,
): SsmConnectionView["actions"] => {
  const none = { start: false, stop: false, reconnect: false, loginAndStart: false };
  const needsSignIn = session.state !== "valid" && session.state !== "removed";
  if (session.state === "removed") {
    return state === "up" ? { ...none, stop: true } : none;
  }
  switch (state) {
    case "up":
      return { ...none, stop: true, reconnect: true };
    case "down":
    case "failing":
      return { ...none, reconnect: true, start: !needsSignIn, loginAndStart: needsSignIn };
    case "stopped":
      return { ...none, start: !needsSignIn, loginAndStart: needsSignIn };
    case "starting":
    case "stopping":
      return none;
  }
};

const connection = (overrides: Partial<SsmConnectionView> = {}): SsmConnectionView => {
  const merged = baseConnection(overrides);
  return { ...merged, actions: overrides.actions ?? actionsFor(merged.state, merged.session) };
};

const baseConnection = (overrides: Partial<SsmConnectionView> = {}): SsmConnectionView => ({
  id: "workstation",
  origin: "saved",
  name: "Workstation",
  kind: "ssh-over-ssm",
  state: "up",
  sinceTime: "06:11",
  upSpan: "9 h 50 min",
  session: validSession,
  ports,
  saved: {
    forwards: ports.flatMap(({ localPort, remotePort, label }) =>
      localPort === null ? [] : [{ localPort, remotePort, label }],
    ),
    remotePort: null,
  },
  tunnelRunning: true,
  tunnelEnded: false,
  stopNotFinished: false,
  stopBlockedBy: null,
  portsRead: { responding: 3, total: 4 },
  reason: null,
  job: null,
  signIn: null,
  signInNotFinished: false,
  actions: { start: false, stop: false, reconnect: false, loginAndStart: false },
  proxyCommandLine: null,
  serverPortMove: null,
  machine: "i-0a1b2c3d4e5f67890",
  region: "sa-east-1",
  user: "ubuntu",
  identityFile: null,
  ...overrides,
});

const downExpired = connection({
  state: "down",
  tunnelRunning: false,
  tunnelEnded: false,
  stopNotFinished: false,
  stopBlockedBy: null,
  sinceTime: "03:11",
  upSpan: null,
  session: expiredSession,
  ports: outside,
  portsRead: null,
  reason: { kind: "sso-expired", session: "acme", expiredAtTime: "03:10" },
});

/** A machine the desktop read from machines.json: the connection card, with no edit and no remove. */
const machineCard = (overrides: Partial<SsmConnectionView> = {}): SsmConnectionView =>
  connection({
    id: "mj-staging-db",
    origin: "machine",
    name: "Staging DB",
    ports: [{ localPort: 15432, remotePort: 15432, label: null, state: "responding" }],
    saved: { forwards: [], remotePort: null },
    portsRead: { responding: 1, total: 1 },
    machine: "",
    region: "",
    user: null,
    ...overrides,
  });

const machineDownExpired = machineCard({
  state: "down",
  tunnelRunning: false,
  sinceTime: "03:11",
  upSpan: null,
  session: expiredSession,
  ports: [{ localPort: 15432, remotePort: 15432, label: null, state: "outside-tunnel" }],
  portsRead: null,
  reason: downExpired.reason,
  actions: actionsFor("down", expiredSession),
});

const view = (
  connections: readonly SsmConnectionView[],
  overrides: Partial<SsmSectionView> = {},
): SsmSectionView => ({
  connections,
  machines: [],
  awsSessions: [{ name: "acme", region: "sa-east-1", expired: false, live: true }],
  regions: ["sa-east-1", "us-east-1"],
  canSearchMachines: true,
  importPanel: { status: "hosts", hosts: [] },
  unreadable: false,
  ...overrides,
});

const actionSpies = () =>
  ({
    onStart: vi.fn(),
    onStop: vi.fn(),
    onReconnect: vi.fn(),
    onLoginAndStart: vi.fn(),
    onSignInOnly: vi.fn(),
    onCancelJob: vi.fn(),
    onSave: vi.fn(async () => true),
    onRemove: vi.fn(),
    onSearchMachines: vi.fn<SsmSectionActions["onSearchMachines"]>(async () => ({
      status: "none",
    })),
    onReload: vi.fn(),
    onOpenImport: vi.fn(),
    onCopyProxyCommand: vi.fn(),
    onDismissProxyCommand: vi.fn(),
    onGoToAws: vi.fn(),
    onSignInActions: {
      onOpenBrowser: vi.fn(),
      onCopyCode: vi.fn(),
    },
  }) satisfies SsmSectionActions;

async function renderSsm(sectionView: SsmSectionView, actions = actionSpies()) {
  const screen = await render(<SsmSettingsSection view={sectionView} actions={actions} />, {
    locale: "pt-BR",
  });
  return { screen, actions };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });

interface StateCase {
  readonly label: string;
  readonly view: SsmSectionView;
  readonly texts: readonly string[];
  readonly buttons: readonly string[];
  readonly disabled?: readonly string[];
  readonly absent?: readonly string[];
}

const reasonCase = (label: string, reason: SsmReason, texts: readonly string[]): StateCase => ({
  label,
  view: view([
    connection({
      ...downExpired,
      session: validSession,
      reason,
      actions: actionsFor("down", validSession),
    }),
  ]),
  texts: ["Sem conexão", ...texts],
  buttons: ["Tentar novamente", "Subir o túnel"],
  absent: ["Entrar na AWS e subir o túnel"],
});

const stateCases: readonly StateCase[] = [
  {
    label: "22 no connection yet",
    view: view([]),
    texts: [
      "SSM",
      "Conexões com máquinas na AWS, abertas pelo AWS Systems Manager. Elas usam a sessão da AWS CLI do perfil escolhido, então a AWS CLI v2 precisa estar instalada e com o login feito. Não é preciso ter o plugin do Session Manager instalado.",
      "Nenhuma conexão configurada",
      "Adicione uma máquina na AWS para abrir uma conexão com ela, ou importe um Host do seu ~/.ssh/config.",
    ],
    buttons: ["Adicionar conexão", "Importar do ~/.ssh/config"],
  },
  {
    label: "22 no connection, no AWS session at all",
    view: view([], { awsSessions: [] }),
    texts: ["Entre antes na AWS", "Uma conexão usa uma sessão da AWS. Entre na seção acima."],
    buttons: ["Ir para AWS", "Adicionar conexão", "Importar do ~/.ssh/config"],
    disabled: ["Adicionar conexão", "Importar do ~/.ssh/config"],
  },
  {
    label: "23 up",
    view: view([connection()]),
    texts: [
      "Workstation",
      "Conectada",
      "SSH sobre SSM",
      "túnel no ar há 9 h 50 min · 4 portas",
      "TÚNEL",
      "SESSÃO AWS",
      "PORTAS",
      "No ar",
      "há 9 h 50 min · 4 portas",
      "Válida",
      "acme · expira às 22:02",
      "3 de 4 respondendo",
      "NO MAC",
      "NA MÁQUINA",
      "ESTADO",
      "O QUE É",
      "Ahrena Code da Workstation",
      "Ninguém escuta lá",
    ],
    buttons: ["Reconectar", "Parar o túnel", "Mais ações"],
    absent: ["Subir o túnel", "Entrar na AWS e subir o túnel"],
  },
  {
    label: "23b up, session about to expire",
    view: view([
      connection({
        session: {
          state: "expiring",
          name: "acme",
          span: "14 min",
          time: { phrase: "expires", atTime: "08:09" },
        },
      }),
    ]),
    texts: [
      "Expirando",
      "acme · expira às 08:09",
      "A sessão AWS expira em 14 min",
      "O túnel cai junto. Entre agora e ele continua no ar.",
    ],
    buttons: ["Entrar na AWS", "Parar o túnel"],
    absent: ["Entrar na AWS e subir o túnel"],
  },
  {
    label: "24 down, the AWS login expired",
    view: view([downExpired]),
    texts: [
      "Sem conexão",
      "sem conexão desde 03:11",
      "Fora",
      "desde 03:11 · nenhum processo do túnel",
      "Expirada",
      "acme · expirou às 03:10",
      "Sem leitura",
      "Login da AWS expirou às 03:10",
      "A sessão acme não consegue mais gerar credenciais para esta conexão. Entre de novo e o túnel volta.",
      "Fora do túnel",
    ],
    buttons: ["Entrar e reconectar"],
    absent: [
      "Entrar na AWS e subir o túnel",
      "Só entrar",
      "Subir o túnel",
      "Parar o túnel",
      "Reconectar",
    ],
  },
  reasonCase(
    "25 down, port busy by a process (probe)",
    { kind: "port-busy", port: 14720, process: "node" },
    [
      "Porta 14720 ocupada no Mac por node.",
      "O node deste Mac segura uma porta que o túnel usa; o encaminhamento não sobe.",
      "da sonda da porta",
    ],
  ),
  reasonCase("25 failing, port busy (record)", { kind: "port-busy-record" }, [
    "Porta ocupada no Mac.",
    "Outro processo deste Mac segura uma porta que o túnel usa. Feche-o e tente de novo.",
    "de um padrão conhecido no registro desta execução",
  ]),
  reasonCase("25 failing, SSM agent offline", { kind: "agent-offline" }, [
    "Agente SSM da máquina offline.",
    "A AWS diz que a máquina não está conectada ao SSM: ela pode estar desligada, parada ou sem rede. Ligue-a pelo console da AWS e tente de novo.",
    "de um padrão conhecido no registro desta execução",
  ]),
  {
    label: "25 failing, the login expired at no known time",
    view: view([
      connection({
        ...downExpired,
        session: { state: "expired", name: "acme", time: null },
        reason: { kind: "sso-expired", session: "acme", expiredAtTime: null },
        actions: actionsFor("down", expiredSession),
      }),
    ]),
    texts: ["Login da AWS expirou", "Expirada", "acme"],
    buttons: ["Entrar e reconectar"],
    absent: ["Só entrar", "Tentar novamente"],
  },
  reasonCase(
    "25 failing, the ProxyCommand failed, above the last lines of the output",
    { kind: "proxy-command-failed", outputTail: ["<host> is not reachable", "closed by <host>"] },
    [
      "Túnel fora · o ProxyCommand do SSH falhou.",
      "O comando que abre o caminho pela AWS (ProxyCommand) terminou com erro antes de a conexão SSH começar. Veja as linhas abaixo e tente de novo; se repetir, rode o comando de subir no Terminal.",
      "Últimas linhas da saída",
      "<host> is not reachable closed by <host>",
    ],
  ),
  reasonCase(
    "25 failing, an unmatched exit code above the last lines of the output",
    { kind: "exit-code", code: 1, outputTail: ["the start script stopped early"] },
    [
      "O comando saiu com o código 1.",
      "Nenhum motivo conhecido apareceu. Os detalhes ficam no Diagnóstico.",
      "Últimas linhas da saída",
      "the start script stopped early",
    ],
  ),
  reasonCase("25 failing, exit code", { kind: "exit-code", code: 2 }, [
    "O comando saiu com o código 2.",
    "Nenhum motivo conhecido apareceu. Os detalhes ficam no Diagnóstico.",
    "nenhum padrão reconheceu a saída",
  ]),
  reasonCase("25 failing, command did not finish", { kind: "exit-code", code: null }, [
    "O comando de subir não terminou.",
  ]),
  reasonCase("25 failing, host unknown", { kind: "host-unknown" }, [
    "Túnel fora · host desconhecido no ~/.ssh/config.",
  ]),
  reasonCase("25 failing, key refused", { kind: "key-refused" }, [
    "Túnel fora · chave SSH recusada.",
  ]),
  reasonCase("25 up, the far side is not answering", { kind: "core-not-answering" }, [
    "Túnel no ar, o outro lado não responde.",
  ]),
  {
    label: "24 down, session without sign-in and no reason",
    view: view([
      connection({
        state: "down",
        sinceTime: "03:11",
        session: { state: "none", name: "acme", time: null },
        ports: outside,
        portsRead: null,
      }),
    ]),
    texts: ["Sem conexão", "Sem sessão"],
    buttons: ["Entrar na AWS e subir o túnel"],
    absent: ["Subir o túnel", "Tentar novamente"],
  },
  {
    label: "26 starting",
    view: view([
      connection({
        state: "starting",
        upSpan: null,
        ports: outside,
        portsRead: null,
        job: { step: "start", elapsed: "0:16", limit: "3:00", thenStart: false },
      }),
    ]),
    texts: [
      "Subindo o túnel",
      "Subindo o túnel…",
      "Sessão AWS: Válida · expira às 22:02",
      "subindo o túnel",
      "verificando as portas",
      "0:16 de 3:00",
      "Subindo",
      "abrindo a sessão do SSM",
    ],
    buttons: ["Cancelar"],
    absent: ["Reconectar", "Parar o túnel", "Subir o túnel"],
  },
  {
    label: "26b starting, signing in to AWS with the device code",
    view: view([
      connection({
        state: "starting",
        upSpan: null,
        session: expiredSession,
        ports: outside,
        portsRead: null,
        job: { step: "login", elapsed: "0:48", limit: "5:00", thenStart: true },
        signIn: {
          sessionName: "acme",
          state: { kind: "signing-in", userCode: "ABCD-EFGH", codeRemaining: "9:42" },
        },
      }),
    ]),
    texts: [
      "Entrando na AWS…",
      "Sessão AWS: Expirada · expirou às 03:10",
      "Aguardando você no navegador. Quando terminar, o túnel sobe sozinho.",
      "entrando na AWS",
      "ABCD-EFGH",
      "0:48 de 5:00",
    ],
    buttons: ["Copiar código", "Abrir navegador", "Cancelar"],
  },
  {
    label: "26b sign-in not finished, nothing started",
    view: view([{ ...downExpired, signInNotFinished: true }]),
    texts: ["O login na AWS não terminou", "O túnel não foi iniciado. Tente entrar de novo."],
    buttons: ["Entrar e reconectar"],
  },
  {
    label: "27 stopping",
    view: view([
      connection({
        state: "stopping",
        job: { step: "stop", elapsed: "0:03", limit: "1:00", thenStart: false },
      }),
    ]),
    texts: [
      "Parando o túnel",
      "parando o túnel",
      "Parando o túnel…",
      "As portas deixam de encaminhar para este Mac.",
    ],
    buttons: ["Cancelar"],
    absent: ["Parar o túnel"],
  },
  {
    label: "28 stopped by you",
    view: view([
      connection({ state: "stopped", sinceTime: "19:02", upSpan: null, ports: outside }),
    ]),
    texts: [
      "Parada por você",
      "parada por você",
      "Túnel parado por você às 19:02.",
      "A conexão não some: a última leitura fica embaixo, e nada avisa queda até você subir o túnel de novo.",
      "Parado por você",
      "às 19:02 · quedas não avisam",
    ],
    buttons: ["Subir o túnel"],
    absent: ["Reconectar", "Parar o túnel"],
  },
  {
    label: "28 stopped by you, the session needs a sign-in",
    view: view([
      connection({
        state: "stopped",
        sinceTime: "19:02",
        upSpan: null,
        session: expiredSession,
        ports: outside,
      }),
    ]),
    texts: ["Túnel parado por você às 19:02."],
    buttons: ["Entrar na AWS e subir o túnel"],
    absent: ["Subir o túnel"],
  },
  {
    label: "41 linked session removed",
    view: view([
      connection({
        state: "stopped",
        sinceTime: "19:02",
        upSpan: null,
        session: { state: "removed", name: "acme", time: null },
        ports: outside,
      }),
    ]),
    texts: [
      "Sessão removida",
      "A sessão da AWS acme foi removida. Escolha outra para usar esta conexão.",
    ],
    buttons: ["Escolher sessão"],
    absent: ["Subir o túnel", "Entrar na AWS e subir o túnel"],
  },
  {
    label: "23 up, port-forward connection, the Mac side not known yet",
    view: view([
      connection({
        kind: "port-forward",
        name: "api-staging",
        state: "down",
        sinceTime: "03:11",
        upSpan: null,
        ports: [{ localPort: null, remotePort: 8080, label: null, state: "outside-tunnel" }],
        portsRead: null,
        user: null,
      }),
    ]),
    texts: ["Porta encaminhada", "-", "8080"],
    buttons: ["Subir o túnel"],
  },
  {
    label: "26 starting without a step limit",
    view: view([
      connection({
        state: "starting",
        upSpan: null,
        ports: outside,
        portsRead: null,
        job: { step: "start", elapsed: "0:16", limit: null, thenStart: false },
      }),
    ]),
    texts: ["Subindo o túnel…", "0:16"],
    buttons: ["Cancelar"],
  },
  {
    label: "24 down, the check failed and keeps the last known time",
    view: view([
      connection({
        state: "down",
        sinceTime: "03:11",
        upSpan: null,
        session: {
          state: "check-failed",
          name: "acme",
          time: { phrase: "last-known", atTime: "08:09" },
        },
        ports: outside,
        portsRead: null,
      }),
    ]),
    texts: ["Falha na verificação", "acme · última expiração conhecida 08:09"],
    buttons: ["Entrar na AWS e subir o túnel"],
  },
  {
    label: "23 signing in elsewhere, the last known time",
    view: view([
      connection({
        state: "stopped",
        session: {
          state: "signing-in",
          name: "acme",
          time: { phrase: "last-known", atTime: "08:09" },
        },
        actions: { start: false, stop: false, reconnect: false, loginAndStart: true },
      }),
    ]),
    texts: ["Aguardando você", "acme · última expiração conhecida 08:09"],
    buttons: ["Entrar na AWS e subir o túnel"],
  },
  {
    label: "23 the AWS CLI cannot be used",
    view: view([
      connection({
        state: "stopped",
        session: {
          state: "unavailable",
          name: "acme",
          time: { phrase: "last-known", atTime: "08:09" },
        },
        actions: { start: false, stop: false, reconnect: false, loginAndStart: true },
      }),
    ]),
    texts: ["AWS CLI indisponível", "acme · última expiração conhecida 08:09"],
    buttons: ["Entrar na AWS e subir o túnel"],
  },
  {
    label: "23 machine up, read from machines.json",
    view: view([], { machines: [machineCard()] }),
    texts: [
      "Staging DB",
      "Conectada",
      "No ar",
      "há 9 h 50 min · 1 porta",
      "Válida",
      "acme · expira às 22:02",
      "15432",
      "1 de 1 respondendo",
    ],
    buttons: ["Reconectar", "Parar o túnel"],
    absent: ["Mais ações", "Subir o túnel", "Entrar na AWS e subir o túnel"],
  },
  {
    label: "23c machine up, its machines.json is invalid",
    view: view([], { machines: [machineCard({ stopBlockedBy: "machines-json" })] }),
    texts: ["Staging DB", "Conectada", "No ar"],
    buttons: ["Reconectar", "Parar o túnel"],
    disabled: ["Parar o túnel"],
    absent: ["Subir o túnel"],
  },
  {
    label: "24 machine down, linked session expired",
    view: view([], { machines: [machineDownExpired] }),
    texts: [
      "Staging DB",
      "Sem conexão",
      "Expirada",
      "acme · expirou às 03:10",
      "Login da AWS expirou às 03:10",
    ],
    buttons: ["Entrar e reconectar"],
    absent: ["Subir o túnel", "Parar o túnel", "Mais ações"],
  },
  {
    label: "24 machine down, no linked AWS session",
    view: view([], {
      machines: [
        machineCard({
          state: "down",
          tunnelRunning: false,
          sinceTime: "03:11",
          upSpan: null,
          session: { state: "none", name: "", time: null },
          portsRead: null,
          actions: { start: true, stop: false, reconnect: true, loginAndStart: false },
        }),
      ],
    }),
    texts: ["Staging DB", "Sem sessão"],
    buttons: ["Subir o túnel"],
    absent: ["Mais ações"],
  },
  {
    label: "24 machine down, linked session removed, nothing to choose",
    view: view([], {
      machines: [
        machineCard({
          state: "down",
          tunnelRunning: false,
          upSpan: null,
          session: { state: "removed", name: "gone", time: null },
          portsRead: null,
          actions: { start: false, stop: false, reconnect: false, loginAndStart: false },
        }),
      ],
    }),
    texts: ["Staging DB", "Sessão removida"],
    absent: ["Escolher sessão", "Mais ações", "Subir o túnel"],
    buttons: [],
  },
  {
    label: "38 imported connection, the ProxyCommand line to paste",
    view: view([
      connection({
        proxyCommandLine: "ProxyCommand /opt/ahrena/ssm-proxy %h %p acme sa-east-1",
      }),
    ]),
    texts: [
      "Cole esta linha no Host do seu ~/.ssh/config",
      "ProxyCommand /opt/ahrena/ssm-proxy %h %p acme sa-east-1",
      "Com ela, o ssh e o seu editor abrem esta máquina sem o AWS CLI. O Ahrena Code não altera o arquivo.",
    ],
    buttons: ["Copiar linha"],
  },
];

describe("SsmSettingsSection states", () => {
  it.each(stateCases)("draws state $label and has no accessibility violation", async (state) => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const { screen } = await renderSsm(state.view);
    await using _screen = screen;
    for (const text of state.texts) {
      await expect.element(screen.getByText(text, { exact: true }).first()).toBeVisible();
    }
    for (const name of state.buttons) {
      await expect.element(button(name).first()).toBeVisible();
    }
    for (const name of state.disabled ?? []) {
      await expect.element(button(name).first()).toBeDisabled();
    }
    for (const name of state.absent ?? []) {
      await expect.element(button(name)).not.toBeInTheDocument();
    }
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it("draws a tunnel whose process lives as up, never as without a process, when its far side is silent", async () => {
    const { screen } = await renderSsm(
      view([
        connection({
          state: "down",
          sinceTime: "03:11",
          upSpan: "10 min",
          tunnelRunning: true,
          tunnelEnded: false,
          stopNotFinished: false,
          portsRead: null,
          reason: { kind: "core-not-answering" },
          actions: { start: true, stop: true, reconnect: true, loginAndStart: false },
        }),
      ]),
    );
    await using _screen = screen;
    await expect
      .element(screen.getByText("Túnel no ar, o outro lado não responde.", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText("No ar", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("há 10 min · 4 portas", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Fora", { exact: true })).not.toBeInTheDocument();
    await expect.element(screen.getByText(/nenhum processo do túnel/)).not.toBeInTheDocument();
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it("draws a tunnel the desktop is closing for its expired session as down, closing the tunnel", async () => {
    const { screen } = await renderSsm(
      view([
        connection({
          state: "failing",
          sinceTime: "03:11",
          upSpan: null,
          tunnelRunning: true,
          tunnelEnded: true,
          portsRead: null,
          reason: { kind: "sso-expired", session: "acme", expiredAtTime: "03:10" },
          actions: { start: false, stop: true, reconnect: false, loginAndStart: true },
        }),
      ]),
    );
    await using _screen = screen;
    await expect.element(screen.getByText("Fora", { exact: true }).first()).toBeVisible();
    await expect
      .element(screen.getByText("desde 03:11 · fechando o túnel", { exact: true }))
      .toBeVisible();
    await expect.element(screen.getByText("No ar", { exact: true })).not.toBeInTheDocument();
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it("says a stop did not finish while the tunnel still runs, and offers Tentar novamente", async () => {
    const { screen, actions } = await renderSsm(
      view([
        connection({
          stopNotFinished: true,
          actions: { start: false, stop: true, reconnect: true, loginAndStart: false },
        }),
      ]),
    );
    await using _screen = screen;
    await expect.element(screen.getByText("O túnel não parou.", { exact: true })).toBeVisible();
    await expect
      .element(
        screen.getByText(
          "O comando de parar não terminou a tempo, então o túnel continua no ar. Tente de novo.",
          { exact: true },
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByText("Parado por você")).not.toBeInTheDocument();
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await userEvent.click(button("Tentar novamente"));
    await userEvent.click(
      page.getByRole("alertdialog").getByRole("button", { name: "Parar o túnel" }),
    );
    expect(actions.onStop).toHaveBeenCalledExactlyOnceWith("workstation");
  });

  it("draws every forwarded port with its states", async () => {
    const { screen } = await renderSsm(view([connection()]));
    await using _screen = screen;
    await expect
      .element(
        page.getByRole("row", { name: /14720.*4720.*Respondendo.*Ahrena Code da Workstation/ }),
      )
      .toBeVisible();
    await expect
      .element(page.getByRole("row", { name: /15173.*5173.*Ninguém escuta lá.*front-end/ }))
      .toBeVisible();
  });

  it.each([
    ["busy", "Ocupada no Mac"],
    ["outside-tunnel", "Fora do túnel"],
  ] as const)("names the port state %s", async (state, text) => {
    const { screen } = await renderSsm(
      view([connection({ ports: [{ ...ports[0]!, state }], portsRead: null })]),
    );
    await using _screen = screen;
    await expect.element(screen.getByText(text, { exact: true })).toBeVisible();
  });
});

describe("SsmSettingsSection entry points (state 22)", () => {
  it("hides the header buttons with no connection, since the empty row carries them", async () => {
    const { screen } = await renderSsm(view([]));
    await using _screen = screen;
    await expect.element(button("Adicionar conexão")).toBeEnabled();
    const row = screen
      .getByText("Nenhuma conexão configurada")
      .element()
      .closest("[data-slot=settings-row]");
    expect(row?.textContent).toContain("Adicionar conexão");
    expect(row?.textContent).toContain("Importar do ~/.ssh/config");
    expect(button("Adicionar conexão").elements()).toHaveLength(1);
  });

  it("carries both buttons, disabled with a tooltip, and Ir para AWS when there is no session", async () => {
    const { screen } = await renderSsm(view([], { awsSessions: [] }));
    await using _screen = screen;
    await expect.element(button("Adicionar conexão")).toBeDisabled();
    await expect.element(button("Importar do ~/.ssh/config")).toBeDisabled();
    await expect.element(button("Ir para AWS")).toBeEnabled();
    const row = screen
      .getByText("Entre antes na AWS")
      .element()
      .closest("[data-slot=settings-row]");
    expect(row?.textContent).toContain("Adicionar conexão");
    expect(row?.textContent).toContain("Ir para AWS");
    expect(button("Adicionar conexão").elements()).toHaveLength(1);
  });

  it("moves the buttons to the header once a connection exists", async () => {
    const { screen } = await renderSsm(view([connection()]));
    await using _screen = screen;
    await expect.element(button("Adicionar conexão")).toBeVisible();
    await expect.element(button("Importar do ~/.ssh/config")).toBeVisible();
  });
});

describe("SsmSettingsSection machines (#520)", () => {
  it("shows the empty state only when there are neither connections nor machines", async () => {
    const { screen } = await renderSsm(view([], { machines: [machineCard()] }));
    await using _screen = screen;
    await expect.element(screen.getByText("Staging DB")).toBeVisible();
    await expect.element(screen.getByText("Nenhuma conexão configurada")).not.toBeInTheDocument();
    await expect.element(button("Adicionar conexão")).toBeVisible();
    await expect.element(button("Importar do ~/.ssh/config")).toBeVisible();
  });
});

describe("SsmSettingsSection while a job runs (state 26)", () => {
  const running = {
    state: "starting",
    job: { step: "start", elapsed: "0:16", limit: "3:00", thenStart: false },
  } as const;

  it("leaves only Cancelar clickable beside the ProxyCommand line", async () => {
    const { screen } = await renderSsm(
      view([
        connection({
          ...running,
          proxyCommandLine: "ProxyCommand /opt/ahrena/ssm-proxy %h %p acme sa-east-1",
        }),
      ]),
    );
    await using _screen = screen;
    await expect.element(button("Cancelar")).toBeEnabled();
    await expect.element(button("Copiar linha")).toBeDisabled();
    await expect.element(button("Dispensar")).toBeDisabled();
  });
});

describe("SsmSettingsSection while an automatic restart waits", () => {
  const waiting = connection({
    state: "starting",
    job: null,
    tunnelRunning: false,
    sinceTime: "14:02",
    upSpan: null,
    ports: outside,
    portsRead: null,
    reason: { kind: "exit-code", code: 255, outputTail: [] },
    actions: { start: false, stop: true, reconnect: false, loginAndStart: false },
  });

  it("says the tunnel dropped and is reconnecting on its own (#956/AC-1)", async () => {
    const { screen } = await renderSsm(view([waiting]));
    await using _screen = screen;
    await expect
      .element(screen.getByText("O túnel caiu. Reconectando sozinho.", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it("cancels the pending restart with Cancelar (#956/AC-3)", async () => {
    const { screen, actions } = await renderSsm(view([waiting]));
    await using _screen = screen;
    await userEvent.click(button("Cancelar"));
    expect(actions.onCancelJob).toHaveBeenCalledWith("workstation");
  });

  it("shows no automatic restart while a job runs", async () => {
    const { screen } = await renderSsm(
      view([
        connection({
          state: "starting",
          job: { step: "start", elapsed: "0:16", limit: "3:00", thenStart: false },
        }),
      ]),
    );
    await using _screen = screen;
    await expect
      .element(screen.getByText("O túnel caiu. Reconectando sozinho.", { exact: true }))
      .not.toBeInTheDocument();
  });
});

describe("SsmSettingsSection stop and remove (states 29 and 40)", () => {
  it("confirms before stopping and says what keeps running", async () => {
    const { screen, actions } = await renderSsm(view([connection()]));
    await using _screen = screen;
    await userEvent.click(button("Parar o túnel"));
    await expect
      .element(page.getByRole("alertdialog").getByText("Parar o túnel de Workstation?"))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "As 4 portas deixam de encaminhar para este Mac. O que roda na máquina continua rodando, mas você perde o acesso por aqui até subir o túnel de novo.",
        ),
      )
      .toBeVisible();
    expect(await auditAccessibility(document.body)).toEqual([]);
    expect(actions.onStop).not.toHaveBeenCalled();
    await userEvent.click(
      page.getByRole("alertdialog").getByRole("button", { name: "Parar o túnel" }),
    );
    expect(actions.onStop).toHaveBeenCalledExactlyOnceWith("workstation");
  });

  it("confirms a stop without naming zero ports when the machine forwards none", async () => {
    const { screen, actions } = await renderSsm(
      view([], { machines: [machineCard({ ports: [], portsRead: null })] }),
    );
    await using _screen = screen;
    await userEvent.click(button("Parar o túnel"));
    await expect
      .element(
        page.getByText(
          "O túnel para. O que roda na máquina continua rodando, mas você perde o acesso por aqui até subir o túnel de novo.",
        ),
      )
      .toBeVisible();
    await expect.element(page.getByRole("alertdialog")).not.toHaveTextContent("0 porta");
    expect(actions.onStop).not.toHaveBeenCalled();
  });

  it.each([
    [
      "machines-json",
      "O ~/.ahrena-console/machines.json é inválido. Corrija-o para parar o túnel por aqui.",
    ],
    ["ssh-config", "Não foi possível ler o ~/.ssh/config. Corrija-o para parar o túnel por aqui."],
  ] as const)(
    "disables Stop for a machine whose %s cannot be read, and says why",
    async (source, reason) => {
      const { screen, actions } = await renderSsm(
        view([], { machines: [machineCard({ stopBlockedBy: source })] }),
      );
      await using _screen = screen;
      const stop = button("Parar o túnel");
      await expect.element(stop).toBeDisabled();
      await userEvent.hover(stop.element().parentElement as HTMLElement);
      await expect.element(page.getByText(reason)).toBeVisible();
      expect(actions.onStop).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "machines-json",
      "O ~/.ahrena-console/machines.json é inválido. Corrija-o para subir este túnel por aqui.",
    ],
    [
      "ssh-config",
      "Não foi possível ler o ~/.ssh/config. Corrija-o para subir este túnel por aqui.",
    ],
  ] as const)(
    "disables Start for a machine whose %s cannot be read, and says why (#540/AC-1)",
    async (source, reason) => {
      const { screen, actions } = await renderSsm(
        view([], {
          machines: [
            machineCard({
              state: "stopped",
              tunnelRunning: false,
              ports: [
                { localPort: 15432, remotePort: 15432, label: null, state: "outside-tunnel" },
              ],
              portsRead: null,
              stopBlockedBy: source,
            }),
          ],
        }),
      );
      await using _screen = screen;
      const start = button("Subir o túnel");
      await expect.element(start).toBeDisabled();
      await userEvent.hover(start.element().parentElement as HTMLElement);
      await expect.element(page.getByText(reason)).toBeVisible();
      expect(actions.onStart).not.toHaveBeenCalled();
    },
  );

  it("disables Sign in and start for a machine whose source cannot be read (#540/AC-1)", async () => {
    const { screen, actions } = await renderSsm(
      view([], { machines: [{ ...machineDownExpired, stopBlockedBy: "machines-json" }] }),
    );
    await using _screen = screen;
    const start = button("Entrar e reconectar");
    await expect.element(start).toBeDisabled();
    await userEvent.hover(start.element().parentElement as HTMLElement);
    await expect
      .element(
        page.getByText(
          "O ~/.ahrena-console/machines.json é inválido. Corrija-o para subir este túnel por aqui.",
        ),
      )
      .toBeVisible();
    expect(actions.onLoginAndStart).not.toHaveBeenCalled();
  });

  it("keeps Start enabled for a machine whose source reads (#540/AC-1)", async () => {
    const { screen, actions } = await renderSsm(
      view([], {
        machines: [
          machineCard({
            state: "stopped",
            tunnelRunning: false,
            ports: [{ localPort: 15432, remotePort: 15432, label: null, state: "outside-tunnel" }],
            portsRead: null,
          }),
        ],
      }),
    );
    await using _screen = screen;
    await expect.element(button("Subir o túnel")).toBeEnabled();
    await userEvent.click(button("Subir o túnel"));
    expect(actions.onStart).toHaveBeenCalledExactlyOnceWith("mj-staging-db");
  });

  it("names the local machine in the ports header off macOS, and the Mac on macOS (#540/AC-3)", async () => {
    {
      using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
      const { screen } = await renderSsm(view([connection()]));
      await using _screen = screen;
      await expect.element(screen.getByText("NESTA MÁQUINA", { exact: true })).toBeVisible();
      await expect.element(screen.getByText("NO MAC", { exact: true })).not.toBeInTheDocument();
    }
    {
      using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
      const { screen } = await renderSsm(view([connection()]));
      await using _screen = screen;
      await expect.element(screen.getByText("NO MAC", { exact: true })).toBeVisible();
      await expect
        .element(screen.getByText("NESTA MÁQUINA", { exact: true }))
        .not.toBeInTheDocument();
    }
  });

  it("confirms before removing a connection and says the ssh config is not changed", async () => {
    const { screen, actions } = await renderSsm(view([connection()]));
    await using _screen = screen;
    await userEvent.click(button("Mais ações"));
    await userEvent.click(page.getByRole("menuitem", { name: "Remover conexão" }));
    await expect
      .element(page.getByRole("alertdialog").getByText("Remover a conexão Workstation?"))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "O túnel é parado, se estiver no ar, e a conexão sai deste computador. O seu ~/.ssh/config não é alterado.",
        ),
      )
      .toBeVisible();
    expect(await auditAccessibility(document.body)).toEqual([]);
    await userEvent.click(
      page.getByRole("alertdialog").getByRole("button", { name: "Remover conexão" }),
    );
    expect(actions.onRemove).toHaveBeenCalledExactlyOnceWith("workstation");
  });

  it("offers the ProxyCommand line in the menu for ssh-over-ssm only", async () => {
    const { screen } = await renderSsm(view([connection()]));
    await using _screen = screen;
    await userEvent.click(button("Mais ações"));
    await expect
      .element(page.getByRole("menuitem", { name: "Copiar linha do ProxyCommand" }))
      .toBeVisible();
    await screen.rerender(
      <SsmSettingsSection
        view={view([connection({ kind: "port-forward", ports: [ports[0]!] })])}
        actions={actionSpies()}
      />,
    );
    await userEvent.click(button("Mais ações"));
    await expect
      .element(page.getByRole("menuitem", { name: "Copiar linha do ProxyCommand" }))
      .not.toBeInTheDocument();
  });

  it("turns the menu off while a job runs, saying why", async () => {
    const { screen } = await renderSsm(
      view([
        connection({
          state: "starting",
          job: { step: "start", elapsed: "0:16", limit: "3:00", thenStart: false },
        }),
      ]),
    );
    await using _screen = screen;
    await expect.element(page.getByLabelText("Mais ações")).toBeDisabled();
  });
});

describe("SsmSettingsSection add and edit form (states 35 and 36)", () => {
  it("adds an ssh-over-ssm connection with its forwarded ports, and saves nothing until it is valid", async () => {
    const { screen, actions } = await renderSsm(view([]));
    await using _screen = screen;
    await userEvent.click(button("Adicionar conexão"));
    await expect.element(page.getByRole("heading", { name: "Adicionar conexão" })).toBeVisible();
    await expect.element(button("Salvar")).toBeDisabled();
    await userEvent.fill(page.getByLabelText("Nome", { exact: true }), "Workstation");
    await userEvent.click(page.getByRole("combobox", { name: "Sessão da AWS" }));
    await userEvent.click(page.getByRole("option", { name: "acme" }));
    await expect
      .element(page.getByRole("combobox", { name: "Região" }))
      .toHaveTextContent("sa-east-1");
    await userEvent.fill(page.getByLabelText("Máquina", { exact: true }), "i-0a1b2c3d4e5f67890");
    await userEvent.fill(page.getByLabelText("Usuário SSH", { exact: true }), "ubuntu");
    await userEvent.click(button("Adicionar porta"));
    await userEvent.fill(page.getByLabelText("No Mac"), "14720");
    await userEvent.fill(page.getByLabelText("Na máquina", { exact: true }), "4720");
    await userEvent.fill(page.getByLabelText("O que é (opcional)"), "Ahrena Code");
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await userEvent.click(button("Salvar"));
    expect(actions.onSave).toHaveBeenCalledExactlyOnceWith({
      id: null,
      draft: {
        name: "Workstation",
        kind: "ssh-over-ssm",
        session: "acme",
        region: "sa-east-1",
        machine: "i-0a1b2c3d4e5f67890",
        user: "ubuntu",
        forwards: [{ localPort: "14720", remotePort: "4720", label: "Ahrena Code" }],
        remotePort: "",
        identityFile: null,
      },
      imported: false,
    });
  });

  it("fills the form of an existing connection and warns that changes wait for the next start", async () => {
    const { screen, actions } = await renderSsm(view([connection()]));
    await using _screen = screen;
    await userEvent.click(button("Mais ações"));
    await userEvent.click(page.getByRole("menuitem", { name: "Editar conexão" }));
    await expect.element(page.getByRole("heading", { name: "Editar conexão" })).toBeVisible();
    await expect.element(page.getByLabelText("Nome", { exact: true })).toHaveValue("Workstation");
    await expect
      .element(page.getByLabelText("Máquina", { exact: true }))
      .toHaveValue("i-0a1b2c3d4e5f67890");
    await expect
      .element(page.getByText("As mudanças valem na próxima vez que o túnel subir."))
      .toBeVisible();
    await userEvent.click(button("Salvar"));
    expect(actions.onSave).toHaveBeenCalledWith(expect.objectContaining({ id: "workstation" }));
  });

  it("reopens Edit on the saved ports while the tunnel is up with the ones it started with", async () => {
    const { screen, actions } = await renderSsm(
      view([
        connection({
          ports: [{ localPort: 14000, remotePort: 4000, label: "Old", state: "responding" }],
          saved: {
            forwards: [{ localPort: 15000, remotePort: 5000, label: "New" }],
            remotePort: null,
          },
        }),
      ]),
    );
    await using _screen = screen;
    await userEvent.click(button("Mais ações"));
    await userEvent.click(page.getByRole("menuitem", { name: "Editar conexão" }));
    await expect.element(page.getByLabelText("No Mac")).toHaveValue("15000");
    await userEvent.fill(page.getByLabelText("Nome", { exact: true }), "Renamed");
    await userEvent.click(button("Salvar"));
    expect(actions.onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: expect.objectContaining({
          forwards: [{ localPort: "15000", remotePort: "5000", label: "New" }],
        }),
      }),
    );
  });

  it("checks a port against what the other connections saved, not what their tunnels started with", async () => {
    const { screen, actions } = await renderSsm(
      view([
        connection({
          id: "workstation",
          name: "Workstation",
          ports: [{ localPort: 14720, remotePort: 4720, label: null, state: "outside-tunnel" }],
          saved: {
            forwards: [{ localPort: 14720, remotePort: 4720, label: null }],
            remotePort: null,
          },
        }),
        connection({
          id: "lab",
          name: "Lab",
          ports: [{ localPort: 14720, remotePort: 4720, label: null, state: "responding" }],
          saved: {
            forwards: [{ localPort: 15000, remotePort: 5000, label: null }],
            remotePort: null,
          },
        }),
      ]),
    );
    await using _screen = screen;
    await userEvent.click(button("Mais ações").first());
    await userEvent.click(page.getByRole("menuitem", { name: "Editar conexão" }));
    await userEvent.click(button("Salvar"));
    expect(actions.onSave).toHaveBeenCalledOnce();
  });

  it("closes the form with Cancelar and saves nothing", async () => {
    const { screen, actions } = await renderSsm(view([]));
    await using _screen = screen;
    await userEvent.click(button("Adicionar conexão"));
    await userEvent.click(button("Cancelar"));
    await expect.element(page.getByLabelText("Nome", { exact: true })).not.toBeInTheDocument();
    expect(actions.onSave).not.toHaveBeenCalled();
  });

  it("says in the session list which sessions are expired", async () => {
    const { screen } = await renderSsm(
      view([], {
        awsSessions: [
          { name: "acme", region: "sa-east-1", expired: false, live: true },
          { name: "acme-sandbox", region: "us-east-1", expired: true, live: false },
        ],
      }),
    );
    await using _screen = screen;
    await userEvent.click(button("Adicionar conexão"));
    await userEvent.click(page.getByRole("combobox", { name: "Sessão da AWS" }));
    await expect
      .element(page.getByRole("option", { name: "acme-sandbox (expirada)" }))
      .toBeVisible();
    await expect.element(page.getByRole("option", { name: "acme", exact: true })).toBeVisible();
  });
});

describe("SsmSettingsSection machine picker (state 36)", () => {
  const machines: SsmMachineSearchView = {
    status: "found",
    machines: [
      { id: "i-0a1b2c3d4e5f67890", name: "api", platform: "Linux" },
      { id: "i-0fedcba987654321", name: null, platform: null },
    ],
    truncated: false,
  };
  const search = button("Buscar máquinas");

  /** A search that answers when the test says so. */
  const pending = () => {
    const calls: ((value: SsmMachineSearchView) => void)[] = [];
    const onSearchMachines = vi.fn(
      () => new Promise<SsmMachineSearchView>((resolve) => calls.push(resolve)),
    );
    return { calls, onSearchMachines };
  };
  const open = async (
    sectionView: SsmSectionView,
    actions = actionSpies(),
    sessionOption = "acme",
  ) => {
    const rendered = await renderSsm(sectionView, actions);
    await userEvent.click(button("Adicionar conexão"));
    await userEvent.click(page.getByRole("combobox", { name: "Sessão da AWS" }));
    await userEvent.click(page.getByRole("option", { name: sessionOption, exact: true }));
    return rendered;
  };

  it("searches only when pressed, for the session and region of the form, and says it is looking", async () => {
    const wait = pending();
    const { screen, actions } = await open(view([]), {
      ...actionSpies(),
      onSearchMachines: wait.onSearchMachines,
    });
    await using _screen = screen;
    expect(actions.onSearchMachines).not.toHaveBeenCalled();
    await userEvent.click(search);
    expect(wait.onSearchMachines).toHaveBeenCalledExactlyOnceWith({
      session: "acme",
      region: "sa-east-1",
    });
    await expect.element(page.getByText("Procurando máquinas")).toBeVisible();
    await expect.element(page.getByRole("status", { name: "Carregando" })).toBeVisible();
    await expect.element(search).toBeDisabled();
  });

  it("lists the machines with name and details, and picking one fills the machine", async () => {
    const { screen } = await open(view([]), {
      ...actionSpies(),
      onSearchMachines: vi.fn(async () => machines),
    });
    await using _screen = screen;
    await userEvent.click(search);
    await userEvent.click(page.getByRole("combobox", { name: "Máquinas encontradas" }));
    await expect
      .element(page.getByRole("option", { name: /api.*i-0a1b2c3d4e5f67890 · Linux · Online/ }))
      .toBeVisible();
    await expect
      .element(page.getByRole("option", { name: /i-0fedcba987654321 · Online/ }))
      .toBeVisible();
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await userEvent.click(page.getByRole("option", { name: /api/ }));
    await expect
      .element(page.getByLabelText("Máquina", { exact: true }))
      .toHaveValue("i-0a1b2c3d4e5f67890");
  });

  it("says nothing was found, naming the region, and keeps typing the id possible", async () => {
    const { screen } = await open(view([]), {
      ...actionSpies(),
      onSearchMachines: vi.fn(async () => ({ status: "none" }) as const),
    });
    await using _screen = screen;
    await userEvent.click(search);
    await expect.element(page.getByText("Nenhuma máquina encontrada")).toBeVisible();
    await expect
      .element(
        page.getByText(
          "Não há máquinas gerenciadas pelo SSM e online em sa-east-1 para esta sessão. Troque a região ou a sessão, ou digite o id.",
        ),
      )
      .toBeVisible();
    await userEvent.fill(page.getByLabelText("Máquina", { exact: true }), "i-0a1b2c3d4e5f67890");
    await expect
      .element(page.getByLabelText("Máquina", { exact: true }))
      .toHaveValue("i-0a1b2c3d4e5f67890");
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it.each([
    ["expired", "A sessão expirou. Entre de novo e busque outra vez."],
    [
      "denied",
      "O papel desta sessão não tem permissão para listar as máquinas. Digite o id ou use um papel que tenha.",
    ],
    ["timed-out", "A AWS demorou demais para responder. Tente de novo ou digite o id."],
    ["failed", "A busca não funcionou. Tente de novo ou digite o id."],
  ] as const)(
    "says why the search failed (%s) and offers to try again",
    async (reason, sentence) => {
      const onSearchMachines = vi
        .fn<SsmSectionActions["onSearchMachines"]>()
        .mockResolvedValueOnce({ status: "failed", reason })
        .mockResolvedValueOnce(machines);
      const { screen } = await open(view([]), { ...actionSpies(), onSearchMachines });
      await using _screen = screen;
      await userEvent.click(search);
      await expect.element(page.getByText("Não foi possível listar as máquinas")).toBeVisible();
      await expect.element(page.getByText(sentence)).toBeVisible();
      expect(await auditAccessibility(screen.container)).toEqual([]);
      await userEvent.click(page.getByRole("button", { name: "Tentar novamente", exact: true }));
      expect(onSearchMachines).toHaveBeenCalledTimes(2);
      await expect
        .element(page.getByRole("combobox", { name: "Máquinas encontradas" }))
        .toBeVisible();
      await expect
        .element(page.getByText("Não foi possível listar as máquinas"))
        .not.toBeInTheDocument();
    },
  );

  it("says a cut list is cut and that the id can be typed", async () => {
    const { screen } = await open(view([]), {
      ...actionSpies(),
      onSearchMachines: vi.fn(async () => ({ ...machines, truncated: true })),
    });
    await using _screen = screen;
    await userEvent.click(search);
    await expect
      .element(
        page.getByText(
          "A lista está incompleta: mostramos só uma parte. Digite o id se não achar a máquina.",
        ),
      )
      .toBeVisible();
  });

  it("is disabled for a session that is not signed in, with the reason reachable by keyboard", async () => {
    const onSearchMachines = vi.fn(async () => machines);
    const { screen } = await open(
      view([], {
        awsSessions: [{ name: "acme", region: "sa-east-1", expired: true, live: false }],
      }),
      { ...actionSpies(), onSearchMachines },
      "acme (expirada)",
    );
    await using _screen = screen;
    await expect.element(search).toBeDisabled();
    const reachable = search.element().parentElement as HTMLElement;
    expect(reachable.tabIndex).toBe(0);
    await userEvent.hover(reachable);
    await expect.element(page.getByText("Entre antes na sessão acme.")).toBeVisible();
    expect(onSearchMachines).not.toHaveBeenCalled();
  });

  it("offers no search when the desktop cannot do it, and typing still works", async () => {
    const { screen } = await open(view([], { canSearchMachines: false }));
    await using _screen = screen;
    await expect.element(search).not.toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Máquina", { exact: true }), "i-0a1b2c3d4e5f67890");
  });

  it("drops the result when the region or the session changes", async () => {
    const { screen } = await open(
      view([], {
        awsSessions: [
          { name: "acme", region: "sa-east-1", expired: false, live: true },
          { name: "beta", region: "us-east-1", expired: false, live: true },
        ],
      }),
      { ...actionSpies(), onSearchMachines: vi.fn(async () => machines) },
    );
    await using _screen = screen;
    const found = page.getByRole("combobox", { name: "Máquinas encontradas" });
    await userEvent.click(search);
    await expect.element(found).toBeVisible();
    await userEvent.click(page.getByRole("combobox", { name: "Região" }));
    await userEvent.click(page.getByRole("option", { name: "us-east-1" }));
    await expect.element(found).not.toBeInTheDocument();
    await userEvent.click(search);
    await expect.element(found).toBeVisible();
    await userEvent.click(page.getByRole("combobox", { name: "Sessão da AWS" }));
    await userEvent.click(page.getByRole("option", { name: "beta" }));
    await expect.element(found).not.toBeInTheDocument();
  });

  it("ignores an answer that arrives after the region changed or after a later press", async () => {
    const wait = pending();
    const { screen } = await open(view([]), {
      ...actionSpies(),
      onSearchMachines: wait.onSearchMachines,
    });
    await using _screen = screen;
    const found = page.getByRole("combobox", { name: "Máquinas encontradas" });
    await userEvent.click(search);
    await userEvent.click(page.getByRole("combobox", { name: "Região" }));
    await userEvent.click(page.getByRole("option", { name: "us-east-1" }));
    await userEvent.click(search);
    expect(wait.calls).toHaveLength(2);
    await act(async () => wait.calls[0]?.(machines));
    await expect.element(found).not.toBeInTheDocument();
    await expect.element(page.getByText("Procurando máquinas")).toBeVisible();
    await act(async () => wait.calls[1]?.({ status: "none" }));
    await expect.element(page.getByText("Nenhuma máquina encontrada")).toBeVisible();
  });

  it("ignores an answer that arrives after the form was closed and opened again", async () => {
    const wait = pending();
    const { screen } = await open(view([]), {
      ...actionSpies(),
      onSearchMachines: wait.onSearchMachines,
    });
    await using _screen = screen;
    await userEvent.click(search);
    await userEvent.click(button("Cancelar"));
    await userEvent.click(button("Adicionar conexão"));
    await act(async () => wait.calls[0]?.(machines));
    await expect
      .element(page.getByRole("combobox", { name: "Máquinas encontradas" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Procurando máquinas")).not.toBeInTheDocument();
  });

  it("searches while editing a connection, for its session and region", async () => {
    const onSearchMachines = vi.fn(async () => machines);
    const { screen } = await renderSsm(view([connection()]), {
      ...actionSpies(),
      onSearchMachines,
    });
    await using _screen = screen;
    await userEvent.click(button("Mais ações"));
    await userEvent.click(page.getByRole("menuitem", { name: "Editar conexão" }));
    await userEvent.click(search);
    expect(onSearchMachines).toHaveBeenCalledExactlyOnceWith({
      session: "acme",
      region: "sa-east-1",
    });
  });
});

describe("SsmSettingsSection import from ~/.ssh/config (states 37 to 39)", () => {
  const hosts = [
    {
      alias: "workstation",
      hostname: "i-0a1b2c3d4e5f67890",
      user: "ubuntu",
      forwards: [
        { localPort: 14720, remotePort: 4720 },
        { localPort: 13000, remotePort: 3000 },
      ],
      skippedForwards: 0,
      identityFile: null,
    },
    {
      alias: "bastion",
      hostname: "mi-0a1b2c3d4e5f67890",
      user: null,
      forwards: [],
      skippedForwards: 2,
      identityFile: null,
    },
  ];

  it("opens the panel, previews a Host and opens the form filled in", async () => {
    const { screen, actions } = await renderSsm(
      view([], { importPanel: { status: "hosts", hosts } }),
    );
    await using _screen = screen;
    await userEvent.click(button("Importar do ~/.ssh/config"));
    expect(actions.onOpenImport).toHaveBeenCalledOnce();
    await expect
      .element(
        page.getByText(
          "O Ahrena Code só lê este arquivo e nunca o altera. Escolha um Host para preencher a conexão.",
        ),
      )
      .toBeVisible();
    await expect
      .element(page.getByText("i-0a1b2c3d4e5f67890 · usuário ubuntu · 2 portas"))
      .toBeVisible();
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await userEvent.click(page.getByRole("radio", { name: /workstation/ }));
    await expect.element(page.getByText("O que será preenchido")).toBeVisible();
    await userEvent.click(button("Importar"));
    await expect.element(page.getByRole("heading", { name: "Adicionar conexão" })).toBeVisible();
    await expect.element(page.getByLabelText("Nome", { exact: true })).toHaveValue("workstation");
    await expect
      .element(page.getByLabelText("Máquina", { exact: true }))
      .toHaveValue("i-0a1b2c3d4e5f67890");
    await expect.element(page.getByLabelText("Usuário SSH", { exact: true })).toHaveValue("ubuntu");
    await expect.element(page.getByLabelText("No Mac").first()).toHaveValue("14720");
  });

  it("counts the forwards it skipped and still imports the rest", async () => {
    const { screen } = await renderSsm(view([], { importPanel: { status: "hosts", hosts } }));
    await using _screen = screen;
    await userEvent.click(button("Importar do ~/.ssh/config"));
    await userEvent.click(page.getByRole("radio", { name: /bastion/ }));
    await expect.element(page.getByText("2 linhas LocalForward foram ignoradas")).toBeVisible();
    await expect
      .element(page.getByText("Não reconhecemos o formato. Adicione essas portas manualmente."))
      .toBeVisible();
    await expect.element(button("Importar")).toBeEnabled();
  });

  it.each([
    [
      "no-file",
      [
        "~/.ssh/config não encontrado",
        "Este Mac não tem ~/.ssh/config. Adicione a conexão manualmente.",
      ],
    ],
    [
      "unreadable",
      [
        "Não foi possível ler o ~/.ssh/config",
        "O Ahrena Code não tem permissão para lê-lo. Confira as permissões do arquivo.",
      ],
    ],
    [
      "no-usable-host",
      [
        "Nenhum Host utilizável",
        "Nenhum Host do arquivo tem como HostName o id de uma máquina gerenciada (i-… ou mi-…).",
      ],
    ],
  ] as const)("explains why there is nothing to import (%s)", async (status, texts) => {
    const { screen, actions } = await renderSsm(view([], { importPanel: { status } }));
    await using _screen = screen;
    await userEvent.click(button("Importar do ~/.ssh/config"));
    for (const text of texts) {
      await expect.element(page.getByText(text, { exact: true })).toBeVisible();
    }
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await userEvent.click(button("Tentar novamente"));
    expect(actions.onOpenImport).toHaveBeenCalledTimes(2);
  });

  it("says every host is already listed, with a way out, instead of showing nothing (#540/AC-2)", async () => {
    const { screen, actions } = await renderSsm(view([], { importPanel: { status: "all-shown" } }));
    await using _screen = screen;
    await userEvent.click(button("Importar do ~/.ssh/config"));
    await expect
      .element(
        page.getByText("Todos os hosts do ~/.ssh/config já estão na lista.", { exact: true }),
      )
      .toBeVisible();
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await userEvent.click(button("Cancelar"));
    await expect
      .element(page.getByText("Todos os hosts do ~/.ssh/config já estão na lista."))
      .not.toBeInTheDocument();
    expect(actions.onOpenImport).toHaveBeenCalledOnce();
  });
});

describe("SsmSettingsSection error alert close", () => {
  it("closes the error alert, and shows it again on a new failure (#932/AC-1)", async () => {
    const { screen } = await renderSsm(view([downExpired]));
    await using _screen = screen;
    await expect.element(page.getByRole("alert")).toBeVisible();
    await userEvent.click(button("Fechar alerta"));
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await screen.rerender(
      <SsmSettingsSection
        view={view([{ ...downExpired, state: "starting" }])}
        actions={actionSpies()}
      />,
    );
    await screen.rerender(
      <SsmSettingsSection view={view([downExpired])} actions={actionSpies()} />,
    );
    await expect.element(page.getByRole("alert")).toBeVisible();
  });
});
