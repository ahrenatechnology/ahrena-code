import { EnvironmentId, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import {
  StartDevelopmentDialog,
  type StartDevelopmentDialogProps,
  type StartDevelopmentFailure,
  type StartDevelopmentModelChoice,
  type StartDevelopmentView,
} from "./StartDevelopmentDialog";

const instanceId = ProviderInstanceId.make("codex");

const instanceEntries = deriveProviderInstanceEntries([
  {
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    displayName: "Work account",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  },
]);

const defaultChoice: StartDevelopmentModelChoice = {
  selection: { instanceId, model: "original" },
  isProjectDefault: true,
};

const pickView = (choice: StartDevelopmentModelChoice = defaultChoice): StartDevelopmentView => ({
  kind: "pick",
  projectTitle: "demo",
  environmentId: EnvironmentId.make("environment"),
  instanceEntries,
  modelOptionsByInstance: new Map([[instanceId, [{ slug: "original", name: "Original model" }]]]),
  choice,
});

function dialog(overrides: Partial<StartDevelopmentDialogProps> = {}) {
  return (
    <StartDevelopmentDialog
      open
      view={pickView()}
      pending={false}
      failure={null}
      onOpenChange={() => {}}
      onPickModel={() => {}}
      onStart={() => {}}
      onAddProject={() => {}}
      onSetUpProviders={() => {}}
      {...overrides}
    />
  );
}

const audit = () => auditAccessibility(page.getByRole("dialog").element());
const button = (name: string) => page.getByRole("button", { name, exact: true });

describe("StartDevelopmentDialog", () => {
  it.each([
    {
      name: "D1, project default",
      choice: defaultChoice,
      text: "Account: Work account · project default",
      enabled: true,
    },
    {
      name: "D2, another pick",
      choice: { ...defaultChoice, isProjectDefault: false },
      text: "Account: Work account · this thread only; the project default does not change",
      enabled: true,
    },
    {
      name: "D3, no default model",
      choice: { selection: null, reason: "no-default" } as const,
      text: "This project has no default model. Choose a model to continue.",
      enabled: false,
    },
    {
      name: "D4, default provider unavailable",
      choice: { selection: null, reason: "default-unavailable" } as const,
      text: "The default model's provider is not available on this environment. Choose another.",
      enabled: false,
    },
  ])("#253/AC-2 AC-3 draws $name", async ({ choice, text, enabled }) => {
    await using _screen = await render(dialog({ view: pickView(choice) }));
    await expect.element(page.getByText(text)).toBeVisible();
    if (enabled) await expect.element(button("Start")).toBeEnabled();
    else {
      await expect.element(button("Start")).toBeDisabled();
      await expect.element(button("Choose model")).toBeVisible();
    }
    expect(await audit()).toEqual([]);
  });

  it("#253/AC-1 focuses Start, so confirming takes one key", async () => {
    const onStart = vi.fn();
    await using _screen = await render(dialog({ onStart }));
    await expect.element(button("Start")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onStart).toHaveBeenCalledOnce();
  });

  it("#253/AC-6 names an unmapped repository and cannot confirm it", async () => {
    const onAddProject = vi.fn();
    await using _screen = await render(
      dialog({ view: { kind: "unmapped", repository: "acme/demo" }, onAddProject }),
    );
    await expect
      .element(page.getByText("No project is mapped to the repository acme/demo."))
      .toBeVisible();
    await expect.element(button("Start")).not.toBeInTheDocument();
    expect(await audit()).toEqual([]);
    await button("Add project").click();
    expect(onAddProject).toHaveBeenCalledOnce();
  });

  it("draws D5, no provider, and leads to setup", async () => {
    const onSetUpProviders = vi.fn();
    await using _screen = await render(
      dialog({ view: { kind: "no-provider", projectTitle: "demo" }, onSetUpProviders }),
    );
    await expect.element(page.getByText("No provider available")).toBeVisible();
    await expect.element(button("Start")).not.toBeInTheDocument();
    expect(await audit()).toEqual([]);
    await button("Set up providers").click();
    expect(onSetUpProviders).toHaveBeenCalledOnce();
  });

  it("#253/AC-1 locks a pending start against a second thread and dismissal", async () => {
    const onStart = vi.fn();
    const onOpenChange = vi.fn();
    await using _screen = await render(dialog({ pending: true, onStart, onOpenChange }));
    await expect.element(button("Starting...")).toBeDisabled();
    await expect.element(button("Cancel")).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Original model" })).toBeDisabled();
    await userEvent.keyboard("{Escape}");
    await button("Close").click();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(onStart).not.toHaveBeenCalled();
    expect(await audit()).toEqual([]);
  });

  const failures: ReadonlyArray<{
    name: string;
    failure: StartDevelopmentFailure;
    text: string;
    primary: { name: string; enabled: boolean } | null;
  }> = [
    {
      name: "D8",
      failure: { kind: "provider-disabled" },
      text: "O provedor do modelo escolhido está desativado. Escolha outro modelo ou conta.",
      primary: { name: "Iniciar", enabled: false },
    },
    {
      name: "D9",
      failure: { kind: "not-created", correlationId: "abc-1" },
      text: "A thread não foi criada. Código: abc-1",
      primary: { name: "Tentar de novo", enabled: true },
    },
    {
      name: "D10",
      failure: { kind: "not-started", correlationId: "abc-2" },
      text: "O desenvolvimento não foi iniciado e nada ficou para trás. Código: abc-2",
      primary: { name: "Tentar de novo", enabled: true },
    },
    {
      name: "D11",
      failure: { kind: "issue-too-long" },
      text: "A issue não cabe na primeira mensagem. Encurte a issue e tente de novo.",
      primary: null,
    },
    {
      name: "D12",
      failure: { kind: "issue-closed" },
      text: "Não dá para iniciar o desenvolvimento em uma issue fechada.",
      primary: null,
    },
    {
      name: "D13 rate limit",
      failure: { kind: "tracker", cause: "rate-limited" },
      text: "O rastreador de issues está limitando as requisições. Tente de novo mais tarde.",
      primary: { name: "Tentar de novo", enabled: true },
    },
    {
      name: "D13 unavailable",
      failure: { kind: "tracker", cause: "unavailable" },
      text: "O rastreador de issues não está disponível neste ambiente.",
      primary: { name: "Tentar de novo", enabled: true },
    },
    {
      name: "D13 authentication",
      failure: { kind: "tracker", cause: "unauthenticated" },
      text: "O rastreador de issues está sem credenciais válidas. Confira a conta nas Configurações.",
      primary: { name: "Tentar de novo", enabled: true },
    },
    {
      name: "D13 other",
      failure: { kind: "tracker", cause: "other" },
      text: "A requisição ao rastreador de issues falhou.",
      primary: { name: "Tentar de novo", enabled: true },
    },
  ];

  it.each(failures)("#253/AC-10 draws $name in pt-BR", async ({ failure, text, primary }) => {
    await using _screen = await render(dialog({ failure }), { locale: "pt-BR" });
    await expect.element(page.getByRole("alert").getByText(text)).toBeVisible();
    if (primary === null) {
      await expect.element(button("Cancelar")).not.toBeInTheDocument();
      await expect.element(button("Iniciar")).not.toBeInTheDocument();
      await expect.element(page.getByRole("button", { name: "Fechar" }).last()).toBeVisible();
    } else if (primary.enabled) {
      await expect.element(button(primary.name)).toBeEnabled();
    } else {
      await expect.element(button(primary.name)).toBeDisabled();
    }
    expect(await audit()).toEqual([]);
  });
});
