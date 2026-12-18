import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { AutoPersonaRow } from "./AutoPersonaRow";

// The row's own markup is under test; permission, scope and managed-policy chrome is SettingsRow's.
vi.mock(import("./settingsLayout"), () => ({
  SettingsRow: (({ title, description, control }: Record<string, ReactNode>) => (
    <div>
      <span>{title}</span>
      <p>{description}</p>
      {control}
    </div>
  )) as never,
}));

const TRIGGER = { name: "Personalidade do Auto" } as const;

describe("AutoPersonaRow", () => {
  it("offers neutral, product and delivery only, and reports a pick once", async () => {
    const onValueChange = vi.fn();
    await using screen = await render(
      <AutoPersonaRow value="neutral" onValueChange={onValueChange} />,
      { locale: "pt-BR" },
    );
    await userEvent.click(screen.getByRole("combobox", TRIGGER));
    const options = page.getByRole("option");
    await expect.element(options).toHaveLength(3);
    await expect.element(options.nth(0)).toHaveTextContent("Neutro");
    await expect.element(options.nth(1)).toHaveTextContent("Product Manager");
    await expect.element(options.nth(2)).toHaveTextContent("Tech Lead");
    await userEvent.click(options.nth(2));
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("delivery");
  });

  it("reports nothing when the current value is picked again", async () => {
    const onValueChange = vi.fn();
    await using screen = await render(
      <AutoPersonaRow value="product" onValueChange={onValueChange} />,
      { locale: "pt-BR" },
    );
    await userEvent.click(screen.getByRole("combobox", TRIGGER));
    await userEvent.click(page.getByRole("option", { name: "Product Manager" }));
    expect(onValueChange).not.toHaveBeenCalled();
  });
});
