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
  id: "profile-1",
  name: "empresa-prod",
  file: "empresa-prod.ovpn",
  importedOn: "18/12/2026",
  phase: "idle",
  prompt: null,
  answering: false,
  connected: null,
  reconnecting: null,
  error: null,
  browserSignInNotFinished: false,
  previousUsername: null,
  ...overrides,
});

const view = (overrides: Partial<VpnSectionView> = {}): VpnSectionView => ({
  platform: "supported",
  helper: "approved",
  profiles: [profile()],
  environments: [
    { environmentId: "env-1", label: "Workstation (SSH)", profileName: "empresa-prod" },
  ],
  importing: false,
  invalidImport: null,
  unreadable: false,
  ...overrides,
});

const actionSpies = () =>
  ({
    onImportProfile: vi.fn(),
    onConnect: vi.fn(),
    onAnswer: vi.fn(),
    onCancel: vi.fn(),
    onDisconnect: vi.fn(),
    onRemoveProfile: vi.fn(),
    onOpenSystemSettings: vi.fn(),
    onCheckHelperAgain: vi.fn(),
    onLinkEnvironment: vi.fn(),
    onReadAgain: vi.fn(),
  }) satisfies VpnSectionActions;

async function renderVpn(sectionView: VpnSectionView, actions = actionSpies()) {
  const screen = await render(<VpnSettingsSection view={sectionView} actions={actions} />, {
    locale: "pt-BR",
  });
  return { screen, actions };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });

/** The element that carries the tooltip of a disabled button: its wrapper, since a disabled control takes no pointer. */
const reasonTrigger = (disabled: ReturnType<typeof button>) => {
  const wrapper = disabled.element().parentElement;
  if (wrapper === null) throw new Error("the disabled button has no wrapper");
  return page.elementLocator(wrapper);
};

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
      importing: true,
    }),
    texts: ["Importando perfil", "Escolha o arquivo .ovpn na janela que abriu."],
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
      profiles: [
        connectedProfile,
        profile({ id: "profile-2", name: "empresa-dev", file: "empresa-dev.ovpn" }),
      ],
    }),
    texts: ["empresa-dev", "Conectado"],
    buttons: ["Desconectar", "Conectar"],
    disabled: ["Conectar"],
  },
  {
    label: "#1003/AC-2 a copy outside Applications, Conectar disabled with the reason",
    view: view({ helper: "outside-applications" }),
    texts: [
      "Abra o Ahrena Code pela pasta Aplicativos para usar a VPN",
      "Esta cópia do Ahrena Code não roda da pasta Aplicativos, então não conecta e deixa o auxiliar de rede como está. Importar perfis continua funcionando.",
    ],
    buttons: ["Conectar"],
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
      profiles: [profile({ phase: "waiting-for-browser" })],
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
          reconnecting: { droppedAtTime: "14:30" },
        }),
      ],
    }),
    texts: ["Reconectando", "A conexão caiu às 14:30. Tentando reconectar sozinho."],
    buttons: ["Desconectar"],
  },
  {
    label: "9 error, connection lost",
    view: view({ profiles: [profile({ phase: "error", error: "connection-lost" })] }),
    texts: [
      "Erro",
      "A conexão caiu e não voltou",
      "O servidor da VPN não respondeu. Confira sua internet e tente novamente. Se continuar, peça ajuda a quem administra a VPN.",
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
    label: "10 error, the helper refused the profile",
    view: view({ profiles: [profile({ phase: "error", error: "invalid-profile" })] }),
    texts: [
      "O ajudante de rede recusou este perfil",
      "Remova o perfil e importe um arquivo .ovpn corrigido.",
    ],
    buttons: ["Mais ações"],
    absent: ["Tentar novamente", "Informar credenciais"],
  },
  {
    label: "7 connected without an address",
    view: view({
      profiles: [
        profile({
          phase: "connected",
          connected: { ip: null, sinceTime: "14:02", sinceSpan: "12 min" },
        }),
      ],
    }),
    texts: ["Conectado", "Conectado desde as 14:02 (há 12 min)"],
    buttons: ["Desconectar"],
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
    [
      { kind: "unsupported-directive", directive: "plugin" },
      "O perfil usa uma diretiva que o Ahrena Code não suporta (plugin).",
    ],
    [
      { kind: "unsupported-directive", directive: null },
      "O perfil usa uma diretiva que o Ahrena Code não suporta.",
    ],
    [
      { kind: "external-files", directive: null },
      "O perfil aponta para arquivos fora dele. Use um perfil com os certificados dentro do arquivo.",
    ],
    [
      { kind: "runs-commands", directive: null },
      "O perfil executa comandos neste computador. Por segurança, o Ahrena Code não importa perfis assim.",
    ],
    [{ kind: "duplicate", name: null }, "Já existe um perfil com este nome."],
    [
      { kind: "too-many-profiles", max: 64 },
      "O Ahrena Code guarda até 64 perfis. Remova um antes de importar outro.",
    ],
    [
      { kind: "storage-unavailable" },
      "Não foi possível guardar o perfil neste computador. Tente de novo.",
    ],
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
            reconnecting: phase === "reconnecting" ? { droppedAtTime: "14:30" } : null,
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
  const prompting = (
    prompt: VpnProfileView["prompt"],
    overrides: Partial<VpnProfileView> = {},
  ): VpnSectionView => view({ profiles: [profile({ phase: "connecting", prompt, ...overrides })] });

  it("always sends connect on the click, with no dialog of its own", async () => {
    const { screen, actions } = await renderVpn(view());
    await using _screen = screen;
    await userEvent.click(button("Conectar"));
    expect(actions.onConnect).toHaveBeenCalledExactlyOnceWith("profile-1");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens for an auth prompt, shows the connecting row and sends the answer once", async () => {
    const { screen, actions } = await renderVpn(
      prompting({ kind: "auth", challenge: null, echo: false }),
    );
    await using _screen = screen;
    await expect.element(page.getByRole("dialog")).toBeVisible();
    await expect
      .element(page.getByText("Entrar na VPN empresa-prod", { exact: true }))
      .toBeVisible();
    await expect.element(page.getByLabelText("Código de verificação")).not.toBeInTheDocument();
    expect(await auditAccessibility(document.body)).toEqual([]);
    await userEvent.fill(page.getByLabelText("Nome de usuário"), "maria");
    await userEvent.fill(page.getByLabelText("Senha"), "not-a-real-password");
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Conectar" }));
    expect(actions.onAnswer).toHaveBeenCalledExactlyOnceWith("profile-1", {
      username: "maria",
      password: "not-a-real-password",
    });
    expect(actions.onConnect).not.toHaveBeenCalled();
  });

  it("adds the code field and shows the challenge text when the auth prompt carries one", async () => {
    const { screen, actions } = await renderVpn(
      prompting({ kind: "auth", challenge: "Enter the code from your token", echo: false }),
    );
    await using _screen = screen;
    await expect.element(page.getByText("Enter the code from your token")).toBeVisible();
    await expect
      .element(page.getByLabelText("Código de verificação"))
      .toHaveAttribute("type", "password");
    await userEvent.fill(page.getByLabelText("Nome de usuário"), "maria");
    await userEvent.fill(page.getByLabelText("Senha"), "not-a-real-password");
    await userEvent.fill(page.getByLabelText("Código de verificação"), "123456");
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Conectar" }));
    expect(actions.onAnswer).toHaveBeenCalledWith("profile-1", {
      username: "maria",
      password: "not-a-real-password",
      challengeResponse: "123456",
    });
  });

  it("asks only for the key passphrase on a private key prompt", async () => {
    const { screen, actions } = await renderVpn(
      prompting({ kind: "private_key", challenge: null, echo: false }),
    );
    await using _screen = screen;
    await expect.element(page.getByLabelText("Nome de usuário")).not.toBeInTheDocument();
    await expect.element(page.getByLabelText("Código de verificação")).not.toBeInTheDocument();
    await userEvent.fill(page.getByLabelText("Senha da chave"), "not-a-real-passphrase");
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Conectar" }));
    expect(actions.onAnswer).toHaveBeenCalledExactlyOnceWith("profile-1", {
      password: "not-a-real-passphrase",
    });
  });

  it("asks only for the code on a dynamic challenge and honours echo", async () => {
    const { screen, actions } = await renderVpn(
      prompting({ kind: "dynamic_challenge", challenge: "Code?", echo: true }),
    );
    await using _screen = screen;
    await expect.element(page.getByLabelText("Nome de usuário")).not.toBeInTheDocument();
    await expect
      .element(page.getByLabelText("Código de verificação"))
      .toHaveAttribute("type", "text");
    await userEvent.fill(page.getByLabelText("Código de verificação"), "123456");
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Conectar" }));
    expect(actions.onAnswer).toHaveBeenCalledExactlyOnceWith("profile-1", {
      challengeResponse: "123456",
    });
  });

  it("cannot be submitted while an answer is pending", async () => {
    const { screen } = await renderVpn(
      prompting({ kind: "auth", challenge: null, echo: false }, { answering: true }),
    );
    await using _screen = screen;
    await userEvent.fill(page.getByLabelText("Nome de usuário"), "maria");
    await userEvent.fill(page.getByLabelText("Senha"), "not-a-real-password");
    await expect
      .element(page.getByRole("dialog").getByRole("button", { name: "Conectar" }))
      .toBeDisabled();
  });

  it("sends cancel for the profile when the dialog is cancelled", async () => {
    const { screen, actions } = await renderVpn(
      prompting({ kind: "auth", challenge: null, echo: false }),
    );
    await using _screen = screen;
    await userEvent.click(page.getByRole("dialog").getByRole("button", { name: "Cancelar" }));
    expect(actions.onCancel).toHaveBeenCalledExactlyOnceWith("profile-1");
    expect(actions.onAnswer).not.toHaveBeenCalled();
  });

  it("refills the user name of a retry after refused credentials, with the secrets empty", async () => {
    const { screen, actions } = await renderVpn(
      view({ profiles: [profile({ phase: "error", error: "credentials-refused" })] }),
    );
    await using _screen = screen;
    await userEvent.click(button("Informar credenciais"));
    expect(actions.onConnect).toHaveBeenCalledExactlyOnceWith("profile-1");
    await screen.rerender(
      <VpnSettingsSection
        view={prompting(
          { kind: "auth", challenge: null, echo: false },
          { previousUsername: "maria" },
        )}
        actions={actions}
      />,
    );
    await expect.element(page.getByLabelText("Nome de usuário")).toHaveValue("maria");
    await expect.element(page.getByLabelText("Senha")).toHaveValue("");
  });

  it("opens empty when the view carries no user name to refill", async () => {
    const { screen } = await renderVpn(prompting({ kind: "auth", challenge: null, echo: false }));
    await using _screen = screen;
    await expect.element(page.getByLabelText("Nome de usuário")).toHaveValue("");
  });
});

describe("VpnSettingsSection reasons and refusals", () => {
  it.each([
    ["Tentar novamente", "connection-lost" as const],
    ["Informar credenciais", "credentials-refused" as const],
  ])("explains why %s is disabled while the helper is not approved", async (name, error) => {
    const { screen } = await renderVpn(
      view({ helper: "pending", profiles: [profile({ phase: "error", error })] }),
    );
    await using _screen = screen;
    await expect.element(button(name)).toBeDisabled();
    await userEvent.hover(reasonTrigger(button(name)));
    await expect
      .element(page.getByText("Aprove antes o ajudante de rede nos Ajustes do Sistema."))
      .toBeVisible();
  });

  it("explains why Try again is disabled while another VPN is busy", async () => {
    const { screen } = await renderVpn(
      view({
        profiles: [
          profile({ phase: "error", error: "engine-failed" }),
          { ...connectedProfile, id: "profile-2", name: "lab" },
        ],
      }),
    );
    await using _screen = screen;
    await expect.element(button("Tentar novamente")).toBeDisabled();
    await userEvent.hover(reasonTrigger(button("Tentar novamente")));
    await expect.element(page.getByText("Desconecte lab primeiro.")).toBeVisible();
  });

  it("names the file the import refused", async () => {
    const { screen } = await renderVpn(
      view({ invalidImport: { file: "novo.ovpn", reason: { kind: "no-server" } } }),
    );
    await using _screen = screen;
    await expect.element(screen.getByText("novo.ovpn", { exact: true })).toBeVisible();
  });

  it("draws one row with Try again when the first read failed, and reads again on the click", async () => {
    const { screen, actions } = await renderVpn(
      view({ unreadable: true, profiles: [], environments: [] }),
    );
    await using _screen = screen;
    await expect
      .element(screen.getByText("Não foi possível acessar a VPN local. Tente novamente."))
      .toBeVisible();
    await expect.element(button("Importar perfil .ovpn")).not.toBeInTheDocument();
    await expect.element(button("Importar perfil")).not.toBeInTheDocument();
    await userEvent.click(button("Tentar novamente"));
    expect(actions.onReadAgain).toHaveBeenCalledOnce();
    expect(await auditAccessibility(screen.container)).toEqual([]);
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
    expect(actions.onRemoveProfile).toHaveBeenCalledExactlyOnceWith("profile-1");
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

describe("VpnSettingsSection error alert close and retry", () => {
  const failed = (overrides: Partial<VpnProfileView> = {}) =>
    profile({ phase: "error", error: "connection-lost", ...overrides });
  const section = (profiles: VpnProfileView[]) => (
    <VpnSettingsSection view={view({ profiles })} actions={actionSpies()} />
  );

  it("closes the error alert, and shows it again on a new failure (#932/AC-1)", async () => {
    await using screen = await render(section([failed()]), { locale: "pt-BR" });
    await userEvent.click(button("Fechar alerta"));
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
    await screen.rerender(section([profile({ phase: "connecting" })]));
    await screen.rerender(section([failed({ lastAttemptTime: "14:10" })]));
    await expect.element(page.getByRole("alert")).toBeVisible();
  });

  it("disables Try again with the spinner while pending, then shows the last attempt (#932/AC-2)", async () => {
    await using screen = await render(section([failed({ connectPending: true })]), {
      locale: "pt-BR",
    });
    const retry = page.getByRole("button", { name: /Tentar novamente/ });
    await expect.element(retry).toBeDisabled();
    await expect.element(retry.getByRole("status", { name: "Carregando" })).toBeVisible();
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await screen.rerender(section([failed({ lastAttemptTime: "14:10" })]));
    await expect.element(button("Tentar novamente")).toBeEnabled();
    await expect.element(page.getByText("Última tentativa às 14:10.")).toBeVisible();
  });
});

describe("#1014/AC-2 VpnSettingsSection engine left running in the error phase", () => {
  it("offers Disconnect while the engine still runs", async () => {
    const { screen, actions } = await renderVpn(
      view({
        profiles: [profile({ phase: "error", error: "helper-replaced", engineRunning: true })],
      }),
    );
    await using _screen = screen;
    await userEvent.click(button("Desconectar"));
    expect(actions.onDisconnect).toHaveBeenCalledExactlyOnceWith("profile-1");
    await expect.element(button("Tentar novamente")).toBeVisible();
  });

  it("offers no Disconnect once nothing runs", async () => {
    const { screen } = await renderVpn(
      view({ profiles: [profile({ phase: "error", error: "helper-replaced" })] }),
    );
    await using _screen = screen;
    await expect.element(button("Tentar novamente")).toBeVisible();
    await expect.element(button("Desconectar")).not.toBeInTheDocument();
  });
});

describe("#1014/AC-3 VpnSettingsSection helper handover copy", () => {
  it("explains the helper handover in pt-BR", async () => {
    const { screen } = await renderVpn(
      view({ profiles: [profile({ phase: "error", error: "helper-replaced" })] }),
    );
    await using _screen = screen;
    await expect.element(page.getByText("O ajudante de rede da VPN foi atualizado")).toBeVisible();
    await expect
      .element(
        page.getByText(
          "O ajudante atualizado ainda não respondeu. Aguarde alguns segundos e tente de novo. Se continuar, reinicie este computador.",
        ),
      )
      .toBeVisible();
  });
});
