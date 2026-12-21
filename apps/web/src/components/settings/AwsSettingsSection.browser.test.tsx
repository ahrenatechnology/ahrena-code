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
  name: "barte",
  startUrl: "https://barte.awsapps.com/start",
  region: "us-east-2",
  state,
  account: null,
  ...overrides,
});

const signedIn = session(
  { kind: "valid" },
  { account: { name: "111122223333", role: "AdministratorAccess" } },
);
const expired = session(
  { kind: "expired", expiredAtTime: "09:15" },
  { name: "acme-sandbox", region: "us-east-1" },
);

const view = (
  sessions: readonly AwsSessionView[],
  outOfScope: readonly string[] = [],
): AwsSectionView => ({ sessions, outOfScope });

const actionSpies = () =>
  ({
    onImportFromConfig: vi.fn(),
    onSignIn: vi.fn(),
    onCancelSignIn: vi.fn(),
    onOpenBrowser: vi.fn(),
    onCopyCode: vi.fn(),
  }) satisfies AwsSectionActions;

async function renderAws(sectionView: AwsSectionView, actions = actionSpies()) {
  const screen = await render(<AwsSettingsSection view={sectionView} actions={actions} />, {
    locale: "pt-BR",
  });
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
    label: "14 no session in the AWS config",
    view: view([]),
    texts: [
      "AWS",
      "Sessões do IAM Identity Center encontradas na sua configuração da AWS. Elas usam a AWS CLI, então o login é compartilhado com o seu terminal.",
      "Nenhuma sessão do IAM Identity Center na sua configuração da AWS.",
      "Entrar executa o login da AWS CLI, e a sessão fica no cache da própria CLI.",
    ],
    buttons: ["Importar da configuração da AWS"],
    absent: ["Entrar", "Adicionar sessão"],
  },
  {
    label: "17 signed in, with the account and the role",
    view: view([signedIn, expired]),
    texts: [
      "NUVEM",
      "SESSÃO",
      "CONTA E PAPEL",
      "ESTADO",
      "barte",
      "us-east-2",
      "Válida",
      "111122223333 · AdministratorAccess",
      "Expirada",
      "expirou às 09:15",
    ],
    buttons: ["Entrar de novo", "Entrar"],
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
    label: "20 signed out",
    view: view([session({ kind: "no-session" })]),
    texts: ["Sem sessão", "-", "barte", "us-east-2"],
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
    label: "15 signing in, the CLI opened the browser",
    view: view([session({ kind: "signing-in", userCode: null, codeRemaining: "" })]),
    texts: ["Conclua o login na página que a AWS CLI abriu no navegador."],
    buttons: ["Cancelar"],
    absent: ["Copiar código", "Abrir navegador"],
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
    label: "21 error, no network",
    view: view([session({ kind: "error", cause: "network" })]),
    texts: [
      "Não foi possível alcançar a AWS",
      "Confira sua conexão com a internet e tente de novo.",
    ],
    buttons: ["Entrar", "Gerar novo código"],
  },
  {
    label: "21 error, the sign-in did not finish",
    view: view([session({ kind: "error", cause: "failed" })]),
    texts: [
      "O login não foi concluído",
      "A AWS não conseguiu concluir a solicitação. Tente entrar novamente.",
    ],
    buttons: ["Entrar", "Gerar novo código"],
  },
  {
    label: "14 profiles without IAM Identity Center are listed and not managed",
    view: view([signedIn], ["static-keys"]),
    texts: ["Perfis sem IAM Identity Center", "Eles não são gerenciados aqui.", "static-keys"],
    buttons: ["Entrar de novo"],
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
    for (const name of state.absent ?? []) {
      await expect.element(button(name)).not.toBeInTheDocument();
    }
    if (state.view.outOfScope.length === 0) {
      await expect
        .element(screen.getByText("Perfis sem IAM Identity Center"))
        .not.toBeInTheDocument();
    }
    expect(await auditAccessibility(screen.container)).toEqual([]);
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
  it("signs in the session of the row, and reads the config again from the header", async () => {
    const { screen, actions } = await renderAws(view([expired]));
    await using _screen = screen;
    await userEvent.click(button("Entrar"));
    expect(actions.onSignIn).toHaveBeenCalledExactlyOnceWith("acme-sandbox");
    await userEvent.click(button("Importar da configuração da AWS"));
    expect(actions.onImportFromConfig).toHaveBeenCalledOnce();
  });

  it("cancels the sign-in in progress of its session", async () => {
    const { screen, actions } = await renderAws(
      view([session({ kind: "signing-in", userCode: null, codeRemaining: "" })]),
    );
    await using _screen = screen;
    await userEvent.click(button("Cancelar"));
    expect(actions.onCancelSignIn).toHaveBeenCalledExactlyOnceWith("barte");
  });
});
