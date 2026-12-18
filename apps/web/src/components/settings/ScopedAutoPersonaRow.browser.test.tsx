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
  useScopedSettingsMixed: () => scoped.mixed,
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

describe("ScopedAutoPersonaRow", () => {
  it("sends one autoPersona patch per pick, none on a re-pick, and shows the setting", async () => {
    scoped.autoPersona = "neutral";
    scoped.mixed = false;
    scoped.update.mockClear();
    await using screen = await render(<ScopedAutoPersonaRow />, { locale: "pt-BR" });
    await expect.element(screen.getByRole("combobox", TRIGGER)).toHaveTextContent("Neutro");
    await userEvent.click(screen.getByRole("combobox", TRIGGER));
    await userEvent.click(page.getByRole("option", { name: "Tech Lead" }));
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith({ autoPersona: "delivery" });
    scoped.autoPersona = "delivery";
    await screen.rerender(<ScopedAutoPersonaRow />);
    await expect.element(screen.getByRole("combobox", TRIGGER)).toHaveTextContent("Tech Lead");
    await userEvent.click(screen.getByRole("combobox", TRIGGER));
    await userEvent.click(page.getByRole("option", { name: "Tech Lead" }));
    expect(scoped.update).toHaveBeenCalledTimes(1);
  });

  it("shows Misto when the selected environments disagree, and a pick still patches", async () => {
    scoped.autoPersona = "neutral";
    scoped.mixed = true;
    scoped.update.mockClear();
    await using screen = await render(<ScopedAutoPersonaRow />, { locale: "pt-BR" });
    await expect.element(screen.getByRole("combobox", TRIGGER)).toHaveTextContent("Misto");
    await userEvent.click(screen.getByRole("combobox", TRIGGER));
    await userEvent.click(page.getByRole("option", { name: "Neutro" }));
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith({ autoPersona: "neutral" });
  });
});
