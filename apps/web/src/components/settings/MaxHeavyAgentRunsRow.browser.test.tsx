import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { MaxHeavyAgentRunsRow } from "./MaxHeavyAgentRunsRow";

const scoped = vi.hoisted(() => ({
  maxHeavyAgentRuns: 4,
  mixed: false,
  update: vi.fn(),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the scoped hooks read the live environment store and settings scope; the row is only the glue between them and the field.
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: ((select?: (settings: { maxHeavyAgentRuns: number }) => unknown) => {
    const settings = { maxHeavyAgentRuns: scoped.maxHeavyAgentRuns };
    return select ? select(settings) : settings;
  }) as never,
  useScopedSettingsMixed: () => scoped.mixed,
  useUpdateScopedSettings: () => scoped.update,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- SettingsRow needs the settings scope the scoped hooks above stand in for.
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

const LABEL = "Execuções pesadas ao mesmo tempo nesta máquina";
const DESCRIPTION =
  "Delegações de implementação, teste e revisão além deste número esperam na fila.";
const RESET = "Redefinir o limite de execuções pesadas para o padrão";

function setup({ maxHeavyAgentRuns = 4, mixed = false } = {}) {
  scoped.maxHeavyAgentRuns = maxHeavyAgentRuns;
  scoped.mixed = mixed;
  scoped.update.mockClear();
  return render(<MaxHeavyAgentRunsRow />, { locale: "pt-BR" });
}

const field = () => page.getByRole("textbox", { name: LABEL });

async function commit(text: string) {
  await userEvent.fill(field(), text);
  await userEvent.keyboard("{Enter}");
}

describe("MaxHeavyAgentRunsRow (#612/AC-2 #610/AC-6)", () => {
  it("shows the pt-BR label, its description and the stored limit", async () => {
    await using screen = await setup();
    await expect.element(screen.getByRole("heading", { name: LABEL })).toBeVisible();
    await expect.element(screen.getByText(DESCRIPTION)).toBeVisible();
    await expect.element(field()).toHaveValue("4");
    await expect.element(screen.getByRole("button", { name: RESET })).not.toBeInTheDocument();
  });

  it("sends the typed limit as maxHeavyAgentRuns", async () => {
    await using _screen = await setup();
    await commit("6");
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith(
      { maxHeavyAgentRuns: 6 },
      expect.anything(),
    );
  });

  it.each([
    ["25", 20],
    ["0", 1],
  ])("clamps %s to %i", async (typed, sent) => {
    await using _screen = await setup();
    await commit(typed);
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith(
      { maxHeavyAgentRuns: sent },
      expect.anything(),
    );
  });

  it("goes back to the stored limit when the write fails", async () => {
    await using _screen = await setup();
    scoped.update.mockImplementationOnce((_patch, options: { onFailed: () => void }) =>
      queueMicrotask(options.onFailed),
    );
    await commit("6");
    await expect.element(field()).toHaveValue("4");
  });

  it("resets to the default limit", async () => {
    await using screen = await setup({ maxHeavyAgentRuns: 6 });
    await screen.getByRole("button", { name: RESET }).click();
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith({ maxHeavyAgentRuns: 4 });
  });

  it("shows no value when the selected machines disagree", async () => {
    await using _screen = await setup({ mixed: true });
    await expect.element(field()).toHaveValue("");
  });
});
