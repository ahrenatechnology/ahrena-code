// One case per distinct rendered branch of docs/wireframes/machine-aws-sessions.md (cases taking the same branch are folded, per docs/internals/15_testing.md); the end-to-end skeleton is MachineAwsSessions.browser.test.tsx.
import { EnvironmentId, type MachineAwsMachine, type MachineAwsRow } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { render } from "../../../test/render";
import {
  MachineAwsSessions,
  type MachineAwsEntry,
  type MachineAwsSessionsActions,
  type MachineAwsSessionsView,
} from "./MachineAwsSessions";

const MAC: MachineAwsMachine = { kind: "local", environmentId: null, label: null };
const RENDER: MachineAwsMachine = {
  kind: "environment",
  environmentId: EnvironmentId.make("render-scenarios"),
  label: "Render scenarios",
};
const VERIFICATION_URI = "https://example-portal.awsapps.com/start/#/device?user_code=ABCD-EFGH";
const DEVICE_CODE = {
  verificationUri: VERIFICATION_URI,
  userCode: "ABCD-EFGH",
  expiresAt: "2100-01-01T00:10:00.000Z",
};

const row = (
  machine: MachineAwsMachine,
  overrides: Partial<MachineAwsRow> = {},
): MachineAwsRow => ({
  machine,
  name: "acme",
  state: "valid",
  expiresAt: "2100-01-01T22:02:00.000Z",
  signingIn: false,
  signInAvailable: true,
  deviceCode: null,
  ...overrides,
});

const session = (
  machine: MachineAwsMachine,
  overrides: Partial<MachineAwsRow> = {},
  extra: Partial<Extract<MachineAwsEntry, { kind: "session" }>> = {},
): MachineAwsEntry => ({
  kind: "session",
  key: `${machine.label ?? "mac"}/${overrides.name ?? "acme"}`,
  row: row(machine, overrides),
  state: "valid",
  time: { phrase: "expires", atTime: "22:02" },
  codeRemaining: "9:41",
  outcome: null,
  ...extra,
});

const macValid = session(MAC);
const renderExpired = session(
  RENDER,
  { state: "expired", expiresAt: "2026-12-19T09:15:00.000Z" },
  {
    state: "expired",
    time: { phrase: "expired", atTime: "09:15" },
    profiles: [{ accountId: "123456789012", roleName: "AdministratorAccess" }],
  },
);
const renderSigningIn = (deviceCode: MachineAwsRow["deviceCode"], outcome = null) =>
  session(
    RENDER,
    { state: "expired", signingIn: true, deviceCode },
    { state: "signing-in", time: { phrase: "last-known", atTime: "09:15" }, outcome },
  );

const view = (
  entries: ReadonlyArray<MachineAwsEntry>,
  outOfScope: MachineAwsSessionsView["outOfScope"] = [],
): MachineAwsSessionsView => ({ entries, outOfScope });

const actionSpies = () =>
  ({
    onRefresh: vi.fn(),
    onSignIn: vi.fn(),
    onCancelSignIn: vi.fn(),
    onOpenBrowser: vi.fn(),
    onCopyCode: vi.fn(),
    onRetryMachine: vi.fn(),
    onSignInAll: vi.fn(),
  }) satisfies MachineAwsSessionsActions;

async function renderSessions(sessionsView: MachineAwsSessionsView, actions = actionSpies()) {
  const screen = await render(<MachineAwsSessions view={sessionsView} actions={actions} />, {
    locale: "pt-BR",
  });
  return { screen, actions };
}

const button = (name: string) => page.getByRole("button", { name, exact: true });
const rowOf = (machine: string) => page.getByRole("row", { name: new RegExp(machine) });

interface StateCase {
  readonly label: string;
  readonly view: MachineAwsSessionsView;
  readonly texts: ReadonlyArray<string>;
  readonly buttons: ReadonlyArray<string>;
  readonly absent?: ReadonlyArray<string>;
}

const HEADERS = ["MÁQUINA", "SESSÃO", "CONTA E PAPEL", "ESTADO", "EXPIRA"];

const stateCases: ReadonlyArray<StateCase> = [
  {
    label: "1 populated: the Mac valid and the environment expired",
    view: view([macValid, renderExpired]),
    texts: [
      ...HEADERS,
      "AWS",
      "Atualizar",
      "Este Mac",
      "Render scenarios",
      "—",
      "123456789012 · AdministratorAccess",
      "Válida",
      "Expirada",
      "expira às 22:02",
      "expirou às 09:15",
      "O login roda a AWS CLI na máquina da sessão, e a sessão fica no cache da própria CLI.",
    ],
    buttons: ["Atualizar", "Entrar", "Entrar de novo"],
  },
  {
    label: "2 signing in, code shown",
    view: view([renderSigningIn(DEVICE_CODE)]),
    texts: [
      "Aguardando você",
      "O login está sendo feito em Render scenarios, não neste Mac.",
      "Abra o navegador, entre e confirme que o código da página é este. O código vale por mais 9:41.",
      "ABCD-EFGH",
      VERIFICATION_URI,
    ],
    buttons: ["Copiar código", "Abrir navegador", "Cancelar"],
    absent: ["Entrar", "Entrar de novo"],
  },
  {
    label: "2 signing in on the Mac draws no machine line",
    view: view([
      session(MAC, { signingIn: true, deviceCode: DEVICE_CODE }, { state: "signing-in" }),
    ]),
    texts: ["ABCD-EFGH", VERIFICATION_URI],
    buttons: ["Copiar código", "Abrir navegador", "Cancelar"],
    absent: ["Entrar"],
  },
  {
    label: "3 signing in, waiting for the code",
    view: view([renderSigningIn(null)]),
    texts: [
      "Aguardando você",
      "O login está sendo feito em Render scenarios, não neste Mac.",
      "Aguardando o código de Render scenarios.",
    ],
    buttons: ["Cancelar"],
    absent: ["Copiar código", "Abrir navegador", "Entrar", "Entrar de novo"],
  },
  {
    label: "5 loading: one placeholder row for the environment, the Mac's row stays",
    view: view([macValid, { kind: "loading", key: "render", machine: RENDER }]),
    texts: ["Este Mac", "Válida", "Lendo as sessões de Render scenarios"],
    buttons: ["Entrar"],
  },
  {
    label: "6 error: a machine cannot be read",
    view: view([macValid, { kind: "unreadable", key: "render", machine: RENDER }]),
    texts: [
      "Este Mac",
      "Válida",
      "Não foi possível ler as sessões de Render scenarios. As sessões de lá ficam de fora até ela responder.",
    ],
    buttons: ["Tentar de novo", "Entrar"],
  },
  {
    label: "7 sign-in failed",
    view: view([session(RENDER, { state: "expired" }, { state: "expired", outcome: "failed" })]),
    texts: [
      "Expirada",
      "O login não foi concluído",
      "A AWS não conseguiu concluir o pedido. Tente entrar de novo.",
    ],
    buttons: ["Entrar de novo"],
    absent: ["Gerar novo código"],
  },
  {
    label: "9 a machine whose AWS CLI is missing",
    view: view([
      macValid,
      { kind: "no-sessions", key: "render", machine: RENDER, reason: "missing-cli" },
    ]),
    texts: ["A AWS CLI v2 não está instalada em Render scenarios.", "Válida"],
    buttons: ["Entrar"],
    absent: ["Tentar de novo"],
  },
  {
    label: "9 a machine with no IAM Identity Center session",
    view: view([{ kind: "no-sessions", key: "render", machine: RENDER, reason: "not-configured" }]),
    texts: ["Render scenarios não tem sessões do IAM Identity Center na configuração da AWS."],
    buttons: [],
    absent: ["Entrar", "Entrar de novo", "Tentar de novo"],
  },
  {
    label: "10 expiring, with the primary sign-in",
    view: view([session(RENDER, { state: "expiring" }, { state: "expiring" })]),
    texts: ["Expirando", "expira às 22:02"],
    buttons: ["Entrar de novo"],
  },
  {
    label: "the Mac expired by the rule although its row still says valid",
    view: view([
      session(MAC, {}, { state: "expired", time: { phrase: "last-known", atTime: "08:09" } }),
    ]),
    texts: ["Expirada", "última expiração conhecida 08:09"],
    buttons: ["Entrar de novo"],
    absent: ["Entrar"],
  },
  {
    label: "the Mac's check failed, and the AWS CLI cannot be used",
    view: view([
      session(
        MAC,
        { state: "unknown" },
        { state: "check-failed", time: { phrase: "last-known", atTime: "08:09" } },
      ),
      session(MAC, { name: "beta", state: "unknown" }, { state: "unavailable", time: null }),
    ]),
    texts: [
      "Falha na verificação",
      "última expiração conhecida 08:09",
      "AWS CLI indisponível",
      "-",
    ],
    buttons: ["Entrar"],
  },
  {
    label: "10 never signed in, and not checked",
    view: view([
      session(RENDER, { state: "never", expiresAt: null }, { state: "none", time: null }),
      session(
        RENDER,
        { name: "beta", state: "unknown", expiresAt: null },
        { state: "not-checked", time: null },
      ),
    ]),
    texts: ["Sem sessão", "Não verificada", "-"],
    buttons: ["Entrar"],
  },
  {
    label: "11 empty: no machine reports a session",
    view: view([]),
    texts: [
      "AWS",
      "Atualizar",
      "Nenhuma sessão do IAM Identity Center neste Mac nem em um ambiente conectado.",
    ],
    buttons: ["Atualizar"],
    absent: ["Entrar", "Entrar de novo"],
  },
  {
    label: "profiles without IAM Identity Center, one line per machine",
    view: view([macValid], [{ machine: RENDER, names: ["static-keys"] }]),
    texts: ["Perfis sem IAM Identity Center", "Render scenarios", "static-keys"],
    buttons: ["Entrar"],
  },
];

describe("MachineAwsSessions states", () => {
  it.each(stateCases)("draws state $label and has no accessibility violation", async (state) => {
    const { screen } = await renderSessions(state.view);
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
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });
});

describe("MachineAwsSessions rows", () => {
  it("shows a dash when the profiles carry no account and role, and lists the ones that do", async () => {
    const { screen } = await renderSessions(
      view([
        session(MAC),
        session(
          RENDER,
          {},
          {
            profiles: [
              { accountId: "123456789012", roleName: "Admin" },
              { accountId: "210987654321" },
              { accountId: "111122223333", roleName: "ReadOnly" },
            ],
          },
        ),
      ]),
    );
    await using _screen = screen;
    await expect
      .element(rowOf("Este Mac").getByRole("cell", { name: "—", exact: true }))
      .toBeVisible();
    const environment = rowOf("Render scenarios");
    await expect.element(environment).toMatchTextContent(/123456789012 · Admin/);
    await expect.element(environment).toMatchTextContent(/111122223333 · ReadOnly/);
    await expect.element(environment).not.toMatchTextContent(/210987654321/);
  });

  it("explains why a session cannot sign in from here and does not offer the button", async () => {
    const { screen, actions } = await renderSessions(
      view([session(RENDER, { signInAvailable: false })]),
    );
    await using _screen = screen;
    await expect.element(button("Entrar")).toBeDisabled();
    expect(await auditAccessibility(screen.container)).toEqual([]);
    // The disabled button takes no pointer or focus; its tabbable wrapper carries the reason.
    const trigger = screen.container.querySelector<HTMLElement>('[data-slot="tooltip-trigger"]');
    if (trigger === null) throw new Error("the disabled sign-in has no tooltip trigger");
    await userEvent.hover(page.elementLocator(trigger));
    await expect
      .element(
        page.getByText(
          "Esta sessão não pode entrar por aqui. Entre pelo terminal de Render scenarios.",
        ),
      )
      .toBeVisible();
    expect(actions.onSignIn).not.toHaveBeenCalled();
  });

  it("draws the code in the monospace treatment with a spinner while it waits", async () => {
    const { screen } = await renderSessions(view([renderSigningIn(DEVICE_CODE)]));
    await using _screen = screen;
    await expect
      .element(page.getByText("ABCD-EFGH", { exact: true }))
      .toHaveClass("font-mono", "tabular-nums");
    await expect.element(page.getByRole("status", { name: "Carregando" }).first()).toBeVisible();
  });
});

describe("MachineAwsSessions actions", () => {
  it("signs in the row's own session, never another machine's", async () => {
    const { screen, actions } = await renderSessions(view([macValid, renderExpired]));
    await using _screen = screen;
    await userEvent.click(
      rowOf("Render scenarios").getByRole("button", { name: "Entrar de novo" }),
    );
    expect(actions.onSignIn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: "acme", machine: RENDER }),
    );
  });

  it("signs in on the Mac's row with the Mac's machine", async () => {
    const { screen, actions } = await renderSessions(view([macValid, renderExpired]));
    await using _screen = screen;
    await userEvent.click(rowOf("Este Mac").getByRole("button", { name: "Entrar", exact: true }));
    expect(actions.onSignIn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ machine: MAC }),
    );
  });

  it("copies the code, opens the link and cancels the sign-in of its row", async () => {
    const { screen, actions } = await renderSessions(view([renderSigningIn(DEVICE_CODE)]));
    await using _screen = screen;
    await userEvent.click(button("Copiar código"));
    expect(actions.onCopyCode).toHaveBeenCalledExactlyOnceWith("ABCD-EFGH");
    await userEvent.click(button("Abrir navegador"));
    expect(actions.onOpenBrowser).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ machine: RENDER, deviceCode: DEVICE_CODE }),
    );
    await userEvent.click(button("Cancelar"));
    expect(actions.onCancelSignIn).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ machine: RENDER }),
    );
  });

  it("asks only the unreadable machine again, and refreshes every machine from the header", async () => {
    const { screen, actions } = await renderSessions(
      view([macValid, { kind: "unreadable", key: "render", machine: RENDER }]),
    );
    await using _screen = screen;
    await userEvent.click(button("Tentar de novo"));
    expect(actions.onRetryMachine).toHaveBeenCalledExactlyOnceWith(RENDER);
    await userEvent.click(button("Atualizar"));
    expect(actions.onRefresh).toHaveBeenCalledOnce();
  });
});

describe("MachineAwsSessions retry and sign in to all", () => {
  it("closes the sign-in error alert of a row (#932/AC-1)", async () => {
    const failed = session(RENDER, { state: "expired" }, { state: "expired", outcome: "failed" });
    const { screen } = await renderSessions(view([failed]));
    await using _screen = screen;
    await userEvent.click(button("Fechar alerta"));
    await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  });

  it("disables the retry with the spinner while pending, then shows the last attempt and why (#932/AC-2)", async () => {
    const { screen } = await renderSessions(
      view([macValid, { kind: "unreadable", key: "render", machine: RENDER, retrying: true }]),
    );
    await using _screen = screen;
    const retry = page.getByRole("button", { name: /Tentar de novo/ });
    await expect.element(retry).toBeDisabled();
    await expect.element(retry.getByRole("status", { name: "Carregando" })).toBeVisible();
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await screen.rerender(
      <MachineAwsSessions
        view={view([
          macValid,
          {
            kind: "unreadable",
            key: "render",
            machine: RENDER,
            retrying: false,
            lastAttempt: { atTime: "14:10", reason: "not-connected" },
          },
        ])}
        actions={actionSpies()}
      />,
    );
    await expect.element(button("Tentar de novo")).toBeEnabled();
    await expect
      .element(page.getByText("Última tentativa às 14:10: Render scenarios não está conectado."))
      .toBeVisible();
  });

  it("offers one Sign in to all for a session on several machines and signs that session in (#932/AC-4)", async () => {
    const { screen, actions } = await renderSessions(
      view([
        session(MAC, { state: "expired" }, { state: "expired", signInAll: "offer" }),
        session(RENDER, { state: "expired" }, { state: "expired", signInAll: "covered" }),
      ]),
    );
    await using _screen = screen;
    await expect.element(button("Entrar de novo")).not.toBeInTheDocument();
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await userEvent.click(button("Entrar em todos"));
    expect(actions.onSignInAll).toHaveBeenCalledExactlyOnceWith("acme");
    expect(actions.onSignIn).not.toHaveBeenCalled();
  });
});
