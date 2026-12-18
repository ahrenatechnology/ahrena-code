import type { AutoPersona } from "@t3tools/contracts";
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
  it.each<{ value: AutoPersona | null; shown: string }>([
    { value: "neutral", shown: "Neutro" },
    { value: "product", shown: "Product Manager" },
    { value: "delivery", shown: "Tech Lead" },
    { value: null, shown: "Misto" },
    // A value the picker does not offer reads as the server treats it: neutral.
    { value: "custom", shown: "Neutro" },
  ])("shows $shown for $value", async ({ value, shown }) => {
    await using screen = await render(<AutoPersonaRow value={value} onValueChange={vi.fn()} />, {
      locale: "pt-BR",
    });
    await expect.element(screen.getByRole("combobox", TRIGGER)).toHaveTextContent(shown);
  });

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
