import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { render } from "../../../test/render";
import type {
  VpnInvalidReason,
  VpnProfileView,
  VpnSectionActions,
  VpnSectionView,
} from "./connectionsView";
import { VpnSettingsSection } from "./VpnSettingsSection";

const profile = (overrides: Partial<VpnProfileView> = {}): VpnProfileView => ({
  name: "empresa-prod",
  file: "empresa-prod.ovpn",
  importedOn: "18/12/2026",
  phase: "idle",
  needsCredentials: true,
  needsVerificationCode: false,
  connected: null,
  reconnecting: null,
  error: null,
  browserSignInNotFinished: false,
  maxAttempts: 5,
  ...overrides,
});

const view = (overrides: Partial<VpnSectionView> = {}): VpnSectionView => ({
  platform: "supported",
  helper: "approved",
  profiles: [profile()],
  environments: [
    { environmentId: "env-1", label: "Workstation (SSH)", profileName: "empresa-prod" },
  ],
  importing: null,
  invalidImport: null,
  ...overrides,
});

const actionSpies = () =>
  ({
    onImportProfile: vi.fn(),
    onConnect: vi.fn(),
    onCancel: vi.fn(),
    onDisconnect: vi.fn(),
    onRemoveProfile: vi.fn(),
    onOpenSystemSettings: vi.fn(),
    onCheckHelperAgain: vi.fn(),
    onLinkEnvironment: vi.fn(),
  }) satisfies VpnSectionActions;

async function renderVpn(sectionView: VpnSectionView, actions = actionSpies()) {
  const screen = await render(<VpnSettingsSection view={sectionView} actions={actions} />, {
    locale: "pt-BR",
  });
  return { screen, actions };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });

interface StateCase {
  readonly label: string;
  readonly view: VpnSectionView;
  readonly texts: readonly string[];
  readonly buttons: readonly string[];
  readonly disabled?: readonly string[];
  readonly absent?: readonly string[];
}

const connectedProfile = profile({
  phase: "connected",
  connected: { ip: "10.8.0.14", sinceTime: "14:02", sinceSpan: "12 min" },
});

const stateCases: readonly StateCase[] = [
  {
    label: "1 no profile yet",
    view: view({ profiles: [], environments: [] }),
    texts: [
      "VPN",
      "Nenhum perfil importado",
      "Importe o arquivo .ovpn que o seu provedor de VPN forneceu. O arquivo é lido neste computador e as credenciais nunca são gravadas em disco.",
    ],
    buttons: ["Importar perfil .ovpn"],
    absent: ["Importar perfil"],
  },
  {
    label: "2 importing",
    view: view({
      profiles: [],
      environments: [],
      importing: { file: "empresa-prod.ovpn" },
    }),
    texts: ["Importando perfil", "Lendo empresa-prod.ovpn e conferindo as diretivas…"],
    buttons: [],
    disabled: ["Importar perfil"],
  },
  {
    label: "3 invalid profile, imported ones stay listed",
    view: view({
      invalidImport: { file: "novo.ovpn", reason: { kind: "no-server" } },
    }),
    texts: [
      "Não foi possível importar o perfil",
      "Perfil inválido",
      "O arquivo não define um servidor (diretiva remote). Peça um arquivo .ovpn completo a quem administra a VPN.",
      "empresa-prod",
    ],
    buttons: ["Escolher outro arquivo", "Importar perfil"],
  },
  {
    label: "4 profile listed, idle",
    view: view(),
    texts: [
      "empresa-prod",
      "Desconectado",
      "empresa-prod.ovpn · importado em 18/12/2026",
      "Workstation (SSH)",
      "VPN neste computador",
      "Desconectar uma VPN afeta todos os ambientes que a usam. Vínculos não isolam tráfego; só uma VPN pode ficar conectada por vez.",
    ],
    buttons: ["Conectar", "Importar perfil", "Mais ações"],
  },
  {
    label: "4 another profile connected, Conectar disabled with its reason",
    view: view({
      profiles: [connectedProfile, profile({ name: "empresa-dev", file: "empresa-dev.ovpn" })],
    }),
    texts: ["empresa-dev", "Conectado"],
    buttons: ["Desconectar", "Conectar"],
    disabled: ["Conectar"],
  },
  {
    label: "6 connecting",
    view: view({ profiles: [profile({ phase: "connecting" })] }),
    texts: ["Conectando", "Autenticando e configurando as rotas. Isso leva alguns segundos."],
    buttons: ["Cancelar"],
    absent: ["Conectar"],
  },
  {
    label: "6b waiting for the browser sign-in",
    view: view({
      profiles: [profile({ phase: "waiting-for-browser", needsCredentials: false })],
    }),
    texts: [
      "Aguardando login no navegador",
      "Conclua o login na página que abriu no navegador. A conexão continua quando você terminar.",
    ],
    buttons: ["Cancelar"],
  },
  {
    label: "6b browser sign-in not finished, back to idle with the warning",
    view: view({ profiles: [profile({ browserSignInNotFinished: true })] }),
    texts: [
      "Desconectado",
      "O login no navegador não foi concluído",
      "Nada foi conectado. Pressione Conectar para tentar de novo.",
    ],
    buttons: ["Conectar"],
  },
  {
    label: "7 connected",
    view: view({ profiles: [connectedProfile] }),
    texts: ["Conectado", "IP 10.8.0.14 · conectado desde as 14:02 (há 12 min)"],
    buttons: ["Desconectar"],
    absent: ["Conectar"],
  },
  {
    label: "7 disconnecting",
    view: view({ profiles: [{ ...connectedProfile, phase: "disconnecting" }] }),
    texts: ["Desconectando"],
    buttons: [],
  },
  {
    label: "8 reconnecting",
    view: view({
      profiles: [
        profile({
          phase: "reconnecting",
          reconnecting: { droppedAtTime: "14:30", attempt: 2 },
        }),
      ],
    }),
    texts: [
      "Reconectando",
      "A conexão caiu às 14:30. Tentando reconectar sozinho (tentativa 2 de 5).",
    ],
    buttons: ["Desconectar"],
  },
  {
    label: "9 error, connection lost",
    view: view({ profiles: [profile({ phase: "error", error: "connection-lost" })] }),
    texts: [
      "Erro",
      "A conexão caiu e não voltou",
      "Depois de 5 tentativas, o servidor da VPN não respondeu. Confira sua internet e tente novamente. Se continuar, peça ajuda a quem administra a VPN.",
    ],
    buttons: ["Tentar novamente", "Mais ações"],
  },
  {
    label: "10 error, credentials refused",
    view: view({ profiles: [profile({ phase: "error", error: "credentials-refused" })] }),
    texts: [
      "Usuário, senha ou código recusados",
      "O servidor da VPN não aceitou as credenciais. Confira os dados e tente de novo. O código de verificação vale por poucos segundos.",
    ],
    buttons: ["Informar credenciais"],
  },
  {
    label: "10 error, server unreachable",
    view: view({ profiles: [profile({ phase: "error", error: "server-unreachable" })] }),
    texts: [
      "Não foi possível alcançar o servidor da VPN",
      "Confira sua conexão com a internet e o endereço do servidor no perfil, e tente de novo.",
    ],
    buttons: ["Tentar novamente"],
  },
  {
    label: "10 error, engine did not start",
    view: view({ profiles: [profile({ phase: "error", error: "engine-failed" })] }),
    texts: [
      "O motor da VPN não iniciou",
      "Reinicie o Ahrena Code e tente de novo. Se continuar, abra o Diagnóstico.",
    ],
    buttons: ["Tentar novamente"],
  },
  {
    label: "12 helper not approved",
    view: view({ helper: "pending" }),
    texts: [
      "Falta aprovar o ajudante de rede no macOS",
      "Para conectar, permita o ajudante do Ahrena Code em Ajustes do Sistema > Geral > Itens de login e extensões. Importar perfis continua disponível.",
    ],
    buttons: ["Abrir Ajustes do Sistema", "Verificar de novo", "Conectar", "Importar perfil"],
    disabled: ["Conectar"],
  },
  {
    label: "13 unsupported platform",
    view: view({ platform: "unsupported", profiles: [], environments: [] }),
    texts: ["A VPN embutida está disponível no macOS. Windows e Linux chegam depois."],
    buttons: [],
    absent: ["Importar perfil", "Importar perfil .ovpn"],
  },
];

describe("VpnSettingsSection states", () => {
  it.each(stateCases)("draws state $label and has no accessibility violation", async (state) => {
    const { screen } = await renderVpn(state.view);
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

  it.each<[VpnInvalidReason, string]>([
    [{ kind: "not-a-profile" }, "Este arquivo não é um perfil do OpenVPN."],
    [{ kind: "too-large" }, "O arquivo é grande demais para ser um perfil."],
    [
      { kind: "external-files", directive: "ca" },
      "O perfil aponta para arquivos fora dele (ca). Use um perfil com os certificados dentro do arquivo.",
    ],
    [
      { kind: "runs-commands", directive: "up" },
      "O perfil executa comandos neste computador (up). Por segurança, o Ahrena Code não importa perfis assim.",
    ],
    [{ kind: "duplicate", name: "empresa-prod" }, "Já existe um perfil chamado empresa-prod."],
  ])("names the reason %j of an invalid profile", async (reason, text) => {
    const { screen } = await renderVpn(
      view({ profiles: [], environments: [], invalidImport: { file: "novo.ovpn", reason } }),
    );
    await using _screen = screen;
    await expect.element(screen.getByText(text, { exact: true })).toBeVisible();
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });
});

describe("VpnSettingsSection helper and progress", () => {
  it("shows no helper warning when there is no profile to connect (decision 3)", async () => {
    const { screen } = await renderVpn(view({ helper: "pending", profiles: [], environments: [] }));
    await using _screen = screen;
    await expect.element(button("Importar perfil .ovpn")).toBeVisible();
    await expect
      .element(screen.getByText("Falta aprovar o ajudante de rede no macOS"))
      .not.toBeInTheDocument();
    await expect.element(button("Verificar de novo")).not.toBeInTheDocument();
  });

  it("shows the helper warning inside the row of the profile", async () => {
    const { screen } = await renderVpn(view({ helper: "pending" }));
    await using _screen = screen;
    const warning = screen.getByText("Falta aprovar o ajudante de rede no macOS");
    await expect.element(warning).toBeVisible();
    let row = warning.element().parentElement;
    while (row && !row.textContent?.includes("empresa-prod.ovpn")) row = row.parentElement;
    expect(row?.textContent).toContain("Desconectado");
    expect(row?.textContent).not.toContain("VPN neste computador");
  });

  it.each([
    ["connecting", "Conectando"],
    ["waiting-for-browser", "Aguardando login no navegador"],
    ["reconnecting", "Reconectando"],
    ["disconnecting", "Desconectando"],
  ] as const)("puts a spinner in the badge while %s", async (phase, label) => {
    const { screen } = await renderVpn(
      view({
        profiles: [
          profile({
            phase,
            reconnecting: phase === "reconnecting" ? { droppedAtTime: "14:30", attempt: 2 } : null,
            connected:
              phase === "disconnecting"
                ? { ip: "10.8.0.14", sinceTime: "14:02", sinceSpan: "12 min" }
                : null,
          }),
        ],
      }),
    );
    await using _screen = screen;
    await expect.element(screen.getByText(label, { exact: true }).first()).toBeVisible();
    await expect.element(page.getByRole("status", { name: "Carregando" })).toBeVisible();
  });

  it("shows no spinner when the profile is idle or connected", async () => {
    const { screen } = await renderVpn(view({ profiles: [connectedProfile] }));
    await using _screen = screen;
    await expect.element(page.getByRole("status", { name: "Carregando" })).not.toBeInTheDocument();
  });
});

describe("VpnSettingsSection credentials prompt (state 5)", () => {
  it("asks for the credentials of a profile that needs them and sends them once", async () => {
    const { screen, actions } = await renderVpn(view());
    await using _screen = screen;
    await userEvent.click(button("Conectar"));
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await expect
      .element(page.getByText("Entrar na VPN empresa-prod", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByLabelText("Código de verificação")).not.toBeInTheDocument();
    expect(await auditAccessibility(document.body)).toEqual([]);
    await userEvent.fill(page.getByLabelText("Nome de usuário"), "maria");
    await userEvent.fill(page.getByLabelText("Senha"), "not-a-real-password");
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Conectar" }));
    expect(actions.onConnect).toHaveBeenCalledExactlyOnceWith({
      profileName: "empresa-prod",
      credentials: { username: "maria", password: "not-a-real-password", verificationCode: null },
    });
  });

  it("shows the verification code field only when the profile asks for it", async () => {
    const { screen, actions } = await renderVpn(
      view({ profiles: [profile({ needsVerificationCode: true })] }),
    );
    await using _screen = screen;
    await userEvent.click(button("Conectar"));
    await userEvent.fill(page.getByLabelText("Nome de usuário"), "maria");
    await userEvent.fill(page.getByLabelText("Senha"), "not-a-real-password");
    await userEvent.fill(page.getByLabelText("Código de verificação"), "123456");
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Conectar" }));
    expect(actions.onConnect).toHaveBeenCalledWith({
      profileName: "empresa-prod",
      credentials: {
        username: "maria",
        password: "not-a-real-password",
        verificationCode: "123456",
      },
    });
  });

  it("sends nothing when the prompt is cancelled", async () => {
    const { screen, actions } = await renderVpn(view());
    await using _screen = screen;
    await userEvent.click(button("Conectar"));
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Cancelar" }));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(actions.onConnect).not.toHaveBeenCalled();
  });

  it("connects at once when the profile needs no credentials", async () => {
    const { screen, actions } = await renderVpn(
      view({ profiles: [profile({ needsCredentials: false })] }),
    );
    await using _screen = screen;
    await userEvent.click(button("Conectar"));
    expect(actions.onConnect).toHaveBeenCalledExactlyOnceWith({
      profileName: "empresa-prod",
      credentials: null,
    });
  });

  it("reopens the prompt from a refused attempt with the user name kept and the secrets empty", async () => {
    const { screen, actions } = await renderVpn(view());
    await using _screen = screen;
    await userEvent.click(button("Conectar"));
    await userEvent.fill(page.getByLabelText("Nome de usuário"), "maria");
    await userEvent.fill(page.getByLabelText("Senha"), "not-a-real-password");
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Conectar" }));
    await screen.rerender(
      <VpnSettingsSection
        view={view({ profiles: [profile({ phase: "error", error: "credentials-refused" })] })}
        actions={actions}
      />,
    );
    await userEvent.click(button("Informar credenciais"));
    await expect.element(page.getByLabelText("Nome de usuário")).toHaveValue("maria");
    await expect.element(page.getByLabelText("Senha")).toHaveValue("");
  });
});

describe("VpnSettingsSection remove profile (state 11)", () => {
  it("confirms before removing, and names what leaves the computer", async () => {
    const { screen, actions } = await renderVpn(view());
    await using _screen = screen;
    await userEvent.click(button("Mais ações"));
    await userEvent.click(page.getByRole("menuitem", { name: "Remover perfil" }));
    await expect
      .element(page.getByRole("alertdialog").getByText("Remover o perfil empresa-prod?"))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "O perfil e o vínculo com os ambientes saem deste computador. O arquivo .ovpn original não é apagado.",
        ),
      )
      .toBeVisible();
    expect(await auditAccessibility(document.body)).toEqual([]);
    expect(actions.onRemoveProfile).not.toHaveBeenCalled();
    await userEvent.click(
      page.getByRole("alertdialog").getByRole("button", { name: "Remover perfil" }),
    );
    expect(actions.onRemoveProfile).toHaveBeenCalledExactlyOnceWith("empresa-prod");
  });

  it("does not remove a connected profile", async () => {
    const { screen, actions } = await renderVpn(view({ profiles: [connectedProfile] }));
    await using _screen = screen;
    await userEvent.click(button("Mais ações"));
    await expect
      .element(page.getByRole("menuitem", { name: "Remover perfil" }))
      .toHaveAttribute("aria-disabled", "true");
    expect(actions.onRemoveProfile).not.toHaveBeenCalled();
  });
});
