import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ScopedAutoPersonaRow } from "./ScopedAutoPersonaRow";

const scoped = vi.hoisted(() => ({
  autoPersona: "neutral" as string,
  mixed: false,
  update: vi.fn(),
}));

vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: ((select: (settings: { autoPersona: string }) => unknown) =>
    select({ autoPersona: scoped.autoPersona })) as never,
  useScopedSettingsMixed: (keys: readonly string[]) => scoped.mixed && keys.includes("autoPersona"),
  useUpdateScopedSettings: () => scoped.update,
}));

vi.mock(import("./settingsLayout"), () => ({
  SettingsRow: (({ description, control }: Record<string, ReactNode>) => (
    <div>
      <p>{description}</p>
      {control}
    </div>
  )) as never,
}));

const TRIGGER = { name: "Personalidade do Auto" } as const;

function setup({ autoPersona = "neutral", mixed = false } = {}) {
  scoped.autoPersona = autoPersona;
  scoped.mixed = mixed;
  scoped.update.mockClear();
}

describe("ScopedAutoPersonaRow", () => {
  it("sends one autoPersona patch per pick and shows the setting", async () => {
    setup();
    await using screen = await render(<ScopedAutoPersonaRow />, { locale: "pt-BR" });
    await expect.element(screen.getByRole("combobox", TRIGGER)).toHaveTextContent("Neutro");
    await userEvent.click(screen.getByRole("combobox", TRIGGER));
    await userEvent.click(page.getByRole("option", { name: "Tech Lead" }));
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith({ autoPersona: "delivery" });
    scoped.autoPersona = "delivery";
    await screen.rerender(<ScopedAutoPersonaRow />);
    await expect.element(screen.getByRole("combobox", TRIGGER)).toHaveTextContent("Tech Lead");
  });

  it("shows Misto when the selected environments disagree, and a pick still patches", async () => {
    setup({ mixed: true });
    await using screen = await render(<ScopedAutoPersonaRow />, { locale: "pt-BR" });
    await expect.element(screen.getByRole("combobox", TRIGGER)).toHaveTextContent("Misto");
    await userEvent.click(screen.getByRole("combobox", TRIGGER));
    await userEvent.click(page.getByRole("option", { name: "Neutro" }));
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith({ autoPersona: "neutral" });
  });
});
