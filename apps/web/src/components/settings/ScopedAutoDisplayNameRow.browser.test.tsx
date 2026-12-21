import { AUTO_DISPLAY_NAME_MAX_LENGTH } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ScopedAutoDisplayNameRow } from "./ScopedAutoDisplayNameRow";

const scoped = vi.hoisted(() => ({
  autoDisplayName: "" as string,
  mixed: false,
  update: vi.fn(),
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the scoped hooks read the live environment store and settings scope; the row is only the glue between them and the field.
vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: ((select: (settings: { autoDisplayName: string }) => unknown) =>
    select({ autoDisplayName: scoped.autoDisplayName })) as never,
  useScopedSettingsMixed: (keys: readonly string[]) =>
    scoped.mixed && keys.includes("autoDisplayName"),
  useUpdateScopedSettings: () => scoped.update,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- SettingsRow needs the settings scope the scoped hooks above stand in for.
vi.mock(import("./settingsLayout"), () => ({
  SettingsRow: (({ description, control }: Record<string, ReactNode>) => (
    <div>
      <p>{description}</p>
      {control}
    </div>
  )) as never,
}));

const FIELD = { name: "Nome do Auto" } as const;

function setup({ autoDisplayName = "", mixed = false } = {}) {
  scoped.autoDisplayName = autoDisplayName;
  scoped.mixed = mixed;
  scoped.update.mockClear();
}

describe("ScopedAutoDisplayNameRow", () => {
  it("shows the Ahrena Auto placeholder when no name is set and caps typing at the contract limit", async () => {
    setup();
    await using screen = await render(<ScopedAutoDisplayNameRow />, { locale: "pt-BR" });
    const field = screen.getByRole("textbox", FIELD);
    await expect.element(field).toHaveValue("");
    await expect.element(field).toHaveAttribute("placeholder", "Ahrena Auto");
    await expect.element(field).toHaveAttribute("maxlength", String(AUTO_DISPLAY_NAME_MAX_LENGTH));
    await expect.element(screen.getByText(/Até 40 caracteres/)).toBeInTheDocument();
  });

  it("sends one trimmed autoDisplayName patch on Enter and shows the stored name", async () => {
    setup();
    await using screen = await render(<ScopedAutoDisplayNameRow />, { locale: "pt-BR" });
    await userEvent.fill(screen.getByRole("textbox", FIELD), "  Ada  ");
    expect(scoped.update).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith({ autoDisplayName: "Ada" });
    scoped.autoDisplayName = "Ada";
    await screen.rerender(<ScopedAutoDisplayNameRow />);
    await expect.element(screen.getByRole("textbox", FIELD)).toHaveValue("Ada");
  });

  it("sends no patch when the trimmed text equals the stored name", async () => {
    setup({ autoDisplayName: "Ada" });
    await using screen = await render(<ScopedAutoDisplayNameRow />, { locale: "pt-BR" });
    await userEvent.fill(screen.getByRole("textbox", FIELD), "  Ada  ");
    await userEvent.keyboard("{Enter}");
    expect(scoped.update).not.toHaveBeenCalled();
  });

  it("clears the name with an empty autoDisplayName patch, spaces included", async () => {
    setup({ autoDisplayName: "Ada" });
    await using screen = await render(<ScopedAutoDisplayNameRow />, { locale: "pt-BR" });
    await userEvent.fill(screen.getByRole("textbox", FIELD), "   ");
    await userEvent.keyboard("{Enter}");
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith({ autoDisplayName: "" });
  });

  it("shows Misto when the selected environments disagree, and a commit still patches", async () => {
    setup({ autoDisplayName: "Ada", mixed: true });
    await using screen = await render(<ScopedAutoDisplayNameRow />, { locale: "pt-BR" });
    const field = screen.getByRole("textbox", FIELD);
    await expect.element(field).toHaveValue("");
    await expect.element(field).toHaveAttribute("placeholder", "Misto");
    await userEvent.fill(field, "Ada");
    await userEvent.keyboard("{Enter}");
    expect(scoped.update).toHaveBeenCalledExactlyOnceWith({ autoDisplayName: "Ada" });
  });
});
