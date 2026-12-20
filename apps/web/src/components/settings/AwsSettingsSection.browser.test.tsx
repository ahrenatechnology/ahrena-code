import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { render } from "../../../test/render";
import type {
  AwsSectionActions,
  AwsSectionView,
  AwsSessionState,
  AwsSessionView,
} from "./connectionsView";
import { AwsSettingsSection } from "./AwsSettingsSection";

const session = (
  state: AwsSessionState,
  overrides: Partial<AwsSessionView> = {},
): AwsSessionView => ({
  name: "acme",
  startUrl: "https://acme.awsapps.com/start",
  region: "sa-east-1",
  state,
  account: null,
  openTunnels: 0,
  ...overrides,
});

const signedIn = session(
  { kind: "valid", expiresAtTime: "22:02", expiresIn: "7 h 58 min" },
  { account: { name: "acme-producao", role: "AdministratorAccess" } },
);
const expired = session(
  { kind: "expired", expiredAtTime: "09:15" },
  { name: "acme-sandbox", region: "us-east-1" },
);

const view = (
  sessions: readonly AwsSessionView[],
  importable: AwsSectionView["importable"] = [],
): AwsSectionView => ({
  sessions,
  regions: ["sa-east-1", "us-east-1"],
  importable,
});

const actionSpies = () =>
  ({
    onAddSession: vi.fn(),
    onImportFromConfig: vi.fn(),
    onSignIn: vi.fn(),
    onCancelSignIn: vi.fn(),
    onOpenBrowser: vi.fn(),
    onCopyCode: vi.fn(),
    onSelectAccount: vi.fn(),
    onChooseAccountAndRole: vi.fn(),
    onChangeAccountOrRole: vi.fn(),
    onSignOut: vi.fn(),
    onRemoveSession: vi.fn(),
  }) satisfies AwsSectionActions;

const element = (sectionView: AwsSectionView, actions: AwsSectionActions): ReactElement => (
  <AwsSettingsSection view={sectionView} actions={actions} />
);

async function renderAws(sectionView: AwsSectionView, actions = actionSpies()) {
  const screen = await render(element(sectionView, actions), { locale: "pt-BR" });
  return { screen, actions };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });

interface StateCase {
  readonly label: string;
  readonly view: AwsSectionView;
  readonly texts: readonly string[];
  readonly buttons: readonly string[];
  readonly absent?: readonly string[];
}

const stateCases: readonly StateCase[] = [
  {
    label: "14 no session yet, the add form is open",
    view: view([]),
    texts: [
      "AWS",
      "Entre pelo IAM Identity Center da sua organização. Não é preciso ter o AWS CLI instalado.",
      "Nenhuma sessão da AWS. Use Adicionar sessão para informar a URL de início e a região.",
      "URL de início",
      "O endereço do portal de acesso da sua organização. O nome da sessão vem dele.",
      "Entrar abre o navegador deste Mac e conclui o login pelo SDK da AWS, sem a AWS CLI.",
    ],
    buttons: ["Entrar", "Adicionar sessão"],
    absent: ["Cancelar"],
  },
  {
    label: "17 signed in, with the account, the role and the expiry",
    view: view([signedIn, expired]),
    texts: [
      "NUVEM",
      "SESSÃO",
      "CONTA E PAPEL",
      "ESTADO",
      "acme",
      "sa-east-1",
      "Válida",
      "acme-producao · AdministratorAccess",
      "expira às 22:02 (em 7 h 58 min)",
      "Expirada",
      "expirou às 09:15",
    ],
    buttons: ["Entrar de novo", "Entrar", "Adicionar sessão"],
  },
  {
    label: "18 expired, with what stops working",
    view: view([expired]),
    texts: [
      "Sua sessão da AWS expirou",
      "Os túneis SSM que usam esta sessão caem junto. Para subi-los de novo, entre de novo.",
    ],
    buttons: ["Entrar"],
    absent: ["Entrar de novo"],
  },
  {
    label: "20 signed out, URL and region kept",
    view: view([session({ kind: "no-session" })]),
    texts: ["Sem sessão", "-", "acme", "sa-east-1"],
    buttons: ["Entrar"],
  },
  {
    label: "15 signing in, with the device code",
    view: view([session({ kind: "signing-in", userCode: "ABCD-EFGH", codeRemaining: "9:42" })]),
    texts: [
      "Aguardando você",
      "ABCD-EFGH",
      "Abra o navegador, entre e confirme que o código da página é este. O código vale por mais 9:42.",
    ],
    buttons: ["Copiar código", "Abrir navegador", "Cancelar"],
    absent: ["Entrar"],
  },
  {
    label: "16 choosing the account and role, lists loading",
    view: view([
      session({ kind: "choosing", accounts: null, roles: null, selectedAccountId: null }),
    ]),
    texts: ["Escolher conta", "Conta", "Papel", "Buscando contas…", "Buscando papéis…"],
    buttons: ["Continuar", "Cancelar"],
  },
  {
    label: "16 choosing the account and role, lists loaded",
    view: view([
      session({
        kind: "choosing",
        accounts: [{ id: "123456789012", name: "acme-producao" }],
        roles: ["AdministratorAccess", "ReadOnlyAccess"],
        selectedAccountId: null,
      }),
    ]),
    texts: [
      "Contas a que você tem acesso neste portal.",
      "O que o Ahrena Code pode fazer nessa conta.",
      "Você pode trocar a conta ou o papel depois, sem entrar de novo.",
    ],
    buttons: ["Continuar"],
  },
  {
    label: "21 error, code expired",
    view: view([session({ kind: "error", cause: "code-expired" })]),
    texts: [
      "Erro",
      "O código expirou",
      "A página da AWS não foi confirmada a tempo. Gere um novo código e tente de novo.",
    ],
    buttons: ["Entrar", "Gerar novo código"],
  },
  {
    label: "21 error, denied in the browser",
    view: view([session({ kind: "error", cause: "denied" })]),
    texts: [
      "O acesso foi negado no navegador",
      "O login foi cancelado ou recusado na página da AWS. Tente de novo.",
    ],
    buttons: ["Entrar", "Gerar novo código"],
  },
  {
    label: "21 error, no network",
    view: view([session({ kind: "error", cause: "network" })]),
    texts: [
      "Não foi possível alcançar a AWS",
      "Confira sua conexão com a internet e tente de novo.",
    ],
    buttons: ["Entrar", "Gerar novo código"],
  },
  {
    label: "21 error, AWS refused the URL",
    view: view([session({ kind: "error", cause: "url-or-region-refused" })]),
    texts: [
      "A AWS não reconheceu esta URL de início ou região",
      "Confira os dois com quem cuida do seu acesso à AWS.",
    ],
    buttons: ["Entrar", "Gerar novo código"],
  },
  {
    label: "21 error, the desktop did not say why",
    view: view([session({ kind: "error", cause: "failed" })]),
    texts: [
      "O login não foi concluído",
      "A AWS não conseguiu concluir a solicitação. Tente entrar novamente.",
    ],
    buttons: ["Entrar", "Gerar novo código"],
  },
  {
    label: "14b sessions found in ~/.aws/config, with the table empty",
    view: view([], [{ name: "corp", region: "eu-west-1" }]),
    texts: ["Sessões encontradas em ~/.aws/config", "corp", "eu-west-1"],
    buttons: ["Importar da configuração da AWS", "Entrar"],
  },
  {
    label: "14b sessions found in ~/.aws/config, with a session already listed",
    view: view([signedIn], [{ name: "corp", region: "eu-west-1" }]),
    texts: ["Sessões encontradas em ~/.aws/config", "corp", "acme-producao · AdministratorAccess"],
    buttons: ["Importar da configuração da AWS", "Entrar de novo"],
  },
  {
    label: "14c storage unavailable, the sign-in lasts until the app quits",
    view: view([
      session(
        { kind: "not-saved", expiresAtTime: "22:02", expiresIn: "7 h 58 min" },
        { account: { name: "acme-producao", role: "AdministratorAccess" } },
      ),
    ]),
    texts: [
      "Não salva",
      "expira às 22:02 (em 7 h 58 min)",
      "Não foi possível guardar a sessão com segurança neste Mac",
      "O login vale até você sair do app e não será mantido depois.",
    ],
    buttons: ["Entrar de novo", "Adicionar sessão"],
    absent: ["Tentar de novo", "Gerar novo código"],
  },
];

describe("AwsSettingsSection states", () => {
  it.each(stateCases)("draws state $label and has no accessibility violation", async (state) => {
    const { screen } = await renderAws(state.view);
    await using _screen = screen;
    for (const text of state.texts) {
      await expect.element(screen.getByText(text, { exact: true }).first()).toBeVisible();
    }
    for (const name of state.buttons) {
      await expect.element(button(name).first()).toBeVisible();
    }
    if (state.view.importable.length === 0) {
      await expect
        .element(screen.getByText("Sessões encontradas em ~/.aws/config"))
        .not.toBeInTheDocument();
    }
    for (const name of state.absent ?? []) {
      await expect.element(button(name)).not.toBeInTheDocument();
    }
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });
});

describe("AwsSettingsSection account and role (state 16)", () => {
  const choosing = (roles: readonly string[] | null) =>
    view([
      session({
        kind: "choosing",
        accounts: [
          { id: "123456789012", name: "acme-producao" },
          { id: "210987654321", name: "acme-sandbox" },
        ],
        roles,
        selectedAccountId: null,
      }),
    ]);

  it("forgets the role when the account changes, so a stale role cannot be sent", async () => {
    const { screen, actions } = await renderAws(
      choosing(["AdministratorAccess", "ReadOnlyAccess"]),
    );
    await using _screen = screen;
    await userEvent.click(page.getByRole("combobox", { name: "Conta" }));
    await userEvent.click(page.getByRole("option", { name: "acme-producao" }));
    await userEvent.click(page.getByRole("combobox", { name: "Papel" }));
    await userEvent.click(page.getByRole("option", { name: "ReadOnlyAccess" }));
    await expect.element(button("Continuar")).toBeEnabled();
    await userEvent.click(page.getByRole("combobox", { name: "Conta" }));
    await userEvent.click(page.getByRole("option", { name: "acme-sandbox" }));
    await expect.element(button("Continuar")).toBeDisabled();
    expect(actions.onChooseAccountAndRole).not.toHaveBeenCalled();
  });

  it("ties the Conta and Papel labels to their selects, so clicking the label opens the list", async () => {
    const { screen } = await renderAws(choosing(["AdministratorAccess", "ReadOnlyAccess"]));
    await using _screen = screen;
    await userEvent.click(page.getByText("Conta", { exact: true }));
    await expect.element(page.getByRole("option", { name: "acme-producao" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(page.getByText("Papel", { exact: true }));
    await expect.element(page.getByRole("option", { name: "ReadOnlyAccess" })).toBeVisible();
  });

  it("keeps Continuar off while the roles of the account are loading", async () => {
    const { screen } = await renderAws(choosing(null));
    await using _screen = screen;
    await userEvent.click(page.getByRole("combobox", { name: "Conta" }));
    await userEvent.click(page.getByRole("option", { name: "acme-producao" }));
    await expect.element(button("Continuar")).toBeDisabled();
  });
});

describe("AwsSettingsSection device code (state 15)", () => {
  it("shows a spinner while it waits for the browser, and the code in the monospace treatment", async () => {
    const { screen } = await renderAws(
      view([session({ kind: "signing-in", userCode: "ABCD-EFGH", codeRemaining: "9:42" })]),
    );
    await using _screen = screen;
    await expect.element(page.getByRole("status", { name: "Carregando" })).toBeVisible();
    await expect.element(page.getByText("ABCD-EFGH")).toHaveClass("font-mono", "tabular-nums");
  });
});

describe("AwsSettingsSection actions", () => {
  it("continues with the account and role picked from what AWS lists", async () => {
    const { screen, actions } = await renderAws(
      view([
        session({
          kind: "choosing",
          accounts: [{ id: "123456789012", name: "acme-producao" }],
          roles: ["AdministratorAccess", "ReadOnlyAccess"],
          selectedAccountId: null,
        }),
      ]),
    );
    await using _screen = screen;
    await expect.element(button("Continuar")).toBeDisabled();
    await userEvent.click(page.getByRole("combobox", { name: "Conta" }));
    await userEvent.click(page.getByRole("option", { name: "acme-producao" }));
    expect(actions.onSelectAccount).toHaveBeenCalledExactlyOnceWith("acme", "123456789012");
    await userEvent.click(page.getByRole("combobox", { name: "Papel" }));
    await userEvent.click(page.getByRole("option", { name: "ReadOnlyAccess" }));
    await userEvent.click(button("Continuar"));
    expect(actions.onChooseAccountAndRole).toHaveBeenCalledExactlyOnceWith({
      sessionName: "acme",
      accountId: "123456789012",
      role: "ReadOnlyAccess",
    });
  });
});

describe("AwsSettingsSection import from the AWS config (state 14b)", () => {
  it("sends one import for the whole block, not one per line", async () => {
    const { screen, actions } = await renderAws(
      view(
        [],
        [
          { name: "corp", region: "eu-west-1" },
          { name: "lab", region: "us-east-1" },
        ],
      ),
    );
    await using _screen = screen;
    await expect.element(page.getByText("lab", { exact: true })).toBeVisible();
    await userEvent.click(button("Importar da configuração da AWS"));
    expect(actions.onImportFromConfig).toHaveBeenCalledOnce();
  });
});

describe("AwsSettingsSection sign out (state 19)", () => {
  it("confirms first when tunnels opened with the session are open, and names them", async () => {
    const { screen, actions } = await renderAws(view([{ ...signedIn, openTunnels: 2 }]));
    await using _screen = screen;
    await userEvent.click(button("Mais ações"));
    await userEvent.click(page.getByRole("menuitem", { name: "Sair" }));
    expect(actions.onSignOut).not.toHaveBeenCalled();
    await expect.element(page.getByRole("alertdialog").getByText("Sair da AWS?")).toBeVisible();
    await expect
      .element(
        page.getByText(
          "Sair encerra a sessão neste computador e fecha os 2 túneis SSM abertos com a sessão acme. Os servidores nos nós continuam rodando.",
        ),
      )
      .toBeVisible();
    expect(await auditAccessibility(document.body)).toEqual([]);
    await userEvent.click(
      page.getByRole("alertdialog").getByRole("button", { name: "Sair e fechar túneis" }),
    );
    expect(actions.onSignOut).toHaveBeenCalledExactlyOnceWith("acme");
  });
});

describe("AwsSettingsSection add session (state 14)", () => {
  it("keeps Entrar off until the URL and the region are valid, then adds the session", async () => {
    const { screen, actions } = await renderAws(view([]));
    await using _screen = screen;
    await expect.element(button("Entrar")).toBeDisabled();
    await userEvent.fill(page.getByLabelText("URL de início"), "https://acme.awsapps.com/start");
    await expect.element(button("Entrar")).toBeDisabled();
    await userEvent.click(page.getByRole("combobox", { name: "Região" }));
    await userEvent.click(page.getByRole("option", { name: "sa-east-1" }));
    await expect.element(button("Entrar")).toBeEnabled();
    await userEvent.click(button("Entrar"));
    expect(actions.onAddSession).toHaveBeenCalledExactlyOnceWith({
      startUrl: "https://acme.awsapps.com/start",
      region: "sa-east-1",
    });
  });

  it("explains an address that is not https on blur, not on each keystroke", async () => {
    const { screen } = await renderAws(view([]));
    await using _screen = screen;
    const input = page.getByLabelText("URL de início");
    await userEvent.type(input, "acme.awsapps.com");
    await expect
      .element(
        page.getByText("Informe um endereço https, como https://minha-org.awsapps.com/start"),
      )
      .not.toBeInTheDocument();
    await userEvent.tab();
    await expect
      .element(
        page.getByText("Informe um endereço https, como https://minha-org.awsapps.com/start"),
      )
      .toBeVisible();
    await expect.element(input).toHaveAttribute("aria-invalid", "true");
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it("opens the same form from the header button when sessions already exist", async () => {
    const { screen } = await renderAws(view([signedIn]));
    await using _screen = screen;
    await expect.element(page.getByLabelText("URL de início")).not.toBeInTheDocument();
    await userEvent.click(button("Adicionar sessão"));
    await expect.element(page.getByLabelText("URL de início")).toBeVisible();
  });
});
