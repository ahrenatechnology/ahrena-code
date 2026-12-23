import { EnvironmentId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { DefaultExecutionMachineRow } from "./DefaultExecutionMachineRow";

const HERE = EnvironmentId.make("env-here");
const WORKSTATION = EnvironmentId.make("env-workstation");
const GONE = EnvironmentId.make("env-gone");

const scoped = vi.hoisted(() => ({
  stored: null as string | null,
  mixed: false,
  linked: new Map<string, string>(),
  update: vi.fn(),
  askedFor: vi.fn(),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the scoped hooks read the live environment store and settings scope; the row is only the glue between them and the select.
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: ((select?: (settings: unknown) => unknown) => {
    const settings = { defaultExecutionEnvironmentId: scoped.stored };
    return select ? select(settings) : settings;
  }) as never,
  useScopedSettingsMixed: () => scoped.mixed,
  useUpdateScopedSettings: () => scoped.update,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the scope provider reads the router and the environment catalog; the row only needs which machine is scoped.
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({ target: { environmentId: "env-here" } })) as never,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the links come from the scoped machine's server.
vi.mock(import("../../state/peerLinks"), async (original) => ({
  ...(await original()),
  useLinkedEnvironments: ((environmentId: string | null, wanted?: string) => {
    scoped.askedFor(environmentId, wanted);
    return scoped.linked;
  }) as never,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- SettingsRow needs the settings scope the hooks above stand in for.
vi.mock(import("./settingsLayout"), () => ({
  SettingsRow: (({ title, description, resetAction, control }: Record<string, ReactNode>) => (
    <div>
      <h3>{title}</h3>
      <p>{description}</p>
      {resetAction}
      {control}
    </div>
  )) as never,
  SettingResetButton: (({ ariaLabel, onClick }: { ariaLabel: string; onClick: () => void }) => (
    <button type="button" aria-label={ariaLabel} onClick={onClick}>
      reset
    </button>
  )) as never,
}));

const LABEL = "Máquina padrão de execução";
const DESCRIPTION =
  "Tarefas de implementação, teste e revisão que o Ahrena Auto delega sem escolher máquina rodam aqui.";
const UNLINKED_HINT =
  "Vincule um ambiente nas configurações de Conexões para escolher outra máquina.";
const RESET = "Redefinir a máquina padrão de execução para esta máquina";
const THIS_MACHINE = "Esta máquina";
const UNLINKED = "Máquina não vinculada";

function setup({
  stored = null as EnvironmentId | null,
  mixed = false,
  linked = [[WORKSTATION, "Workstation"]] as ReadonlyArray<readonly [EnvironmentId, string]>,
} = {}) {
  scoped.stored = stored;
  scoped.mixed = mixed;
  scoped.linked = new Map(linked);
  scoped.update.mockClear();
  scoped.askedFor.mockClear();
  return render(<DefaultExecutionMachineRow />, { locale: "pt-BR" });
}

const select = () => page.getByRole("combobox", { name: LABEL });
const option = (name: string) => page.getByRole("option", { name });

async function pick(name: string) {
  await userEvent.click(select());
  await userEvent.click(option(name));
}

describe("DefaultExecutionMachineRow (#646 #644/AC-7)", () => {
  it("shows the pt-BR label and selects this machine while unset", async () => {
    await using screen = await setup();
    await expect.element(screen.getByRole("heading", { name: LABEL })).toBeVisible();
    await expect.element(screen.getByText(DESCRIPTION)).toBeVisible();
    await expect.element(screen.getByText(UNLINKED_HINT)).not.toBeInTheDocument();
    await expect.element(select()).toHaveTextContent(THIS_MACHINE);
    await expect.element(screen.getByRole("button", { name: RESET })).not.toBeInTheDocument();
    expect(scoped.askedFor).toHaveBeenLastCalledWith(HERE, undefined);
  });

  it("offers this machine and each linked one, and stores the picked one", async () => {
    await using _screen = await setup();
    await userEvent.click(select());
    await expect.element(option(THIS_MACHINE)).toBeVisible();
    await userEvent.click(option("Workstation"));
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith({
      defaultExecutionEnvironmentId: WORKSTATION,
    });
  });

  it("stores null when this machine is picked", async () => {
    await using _screen = await setup({ stored: WORKSTATION });
    await expect.element(select()).toHaveTextContent("Workstation");
    await pick(THIS_MACHINE);
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith({ defaultExecutionEnvironmentId: null });
  });

  it("resets a stored machine to this one", async () => {
    await using screen = await setup({ stored: WORKSTATION });
    await userEvent.click(screen.getByRole("button", { name: RESET }));
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith({ defaultExecutionEnvironmentId: null });
  });

  it("says how to link a machine when none is linked", async () => {
    await using screen = await setup({ linked: [] });
    await expect.element(screen.getByText(UNLINKED_HINT, { exact: false })).toBeVisible();
    await userEvent.click(select());
    await expect.element(option(THIS_MACHINE)).toBeVisible();
    expect(page.getByRole("option").elements()).toHaveLength(1);
  });

  it("shows a stored machine that is no longer linked as its own option", async () => {
    await using screen = await setup({ stored: GONE });
    await expect.element(select()).toHaveTextContent(UNLINKED);
    await expect.element(screen.getByRole("button", { name: RESET })).toBeVisible();
    expect(scoped.askedFor).toHaveBeenLastCalledWith(HERE, GONE);
    await userEvent.click(select());
    await expect.element(option(UNLINKED)).toBeVisible();
  });

  it("reads the scoped machine's own id as this machine", async () => {
    await using _screen = await setup({ stored: HERE });
    await expect.element(select()).toHaveTextContent(THIS_MACHINE);
  });

  it("shows the selection as mixed when the selected machines disagree", async () => {
    await using _screen = await setup({ stored: WORKSTATION, mixed: true });
    await expect.element(select()).toHaveTextContent("Misto");
  });
});
