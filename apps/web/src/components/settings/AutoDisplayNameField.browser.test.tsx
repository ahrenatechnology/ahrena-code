import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { render } from "../../../test/render";
import { AutoDisplayNameField } from "./AutoDisplayNameField";

const FIELD = { name: "Nome do Auto" } as const;
const MAX = 40;
const NEAR_LIMIT = "a".repeat(MAX - 9);

describe("AutoDisplayNameField", () => {
  it("shows the fallback name as a placeholder when no name is set", async () => {
    await using screen = await render(
      <AutoDisplayNameField value="" maxLength={MAX} onValueChange={vi.fn()} />,
      { locale: "pt-BR" },
    );
    const field = screen.getByRole("textbox", FIELD);
    await expect.element(field).toHaveValue("");
    await expect.element(field).toHaveAttribute("placeholder", "Ahrena Auto");
  });

  it("shows the stored name as the value", async () => {
    await using screen = await render(
      <AutoDisplayNameField value="Ada" maxLength={MAX} onValueChange={vi.fn()} />,
      { locale: "pt-BR" },
    );
    await expect.element(screen.getByRole("textbox", FIELD)).toHaveValue("Ada");
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it("commits the trimmed name once, on Enter", async () => {
    const onValueChange = vi.fn();
    await using screen = await render(
      <AutoDisplayNameField value="" maxLength={MAX} onValueChange={onValueChange} />,
      { locale: "pt-BR" },
    );
    await userEvent.type(screen.getByRole("textbox", FIELD), "  Ada  {Enter}");
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("Ada");
  });

  it("commits nothing while typing or when only the spaces around the same name changed", async () => {
    const onValueChange = vi.fn();
    await using screen = await render(
      <AutoDisplayNameField value="Ada" maxLength={MAX} onValueChange={onValueChange} />,
      { locale: "pt-BR" },
    );
    const field = screen.getByRole("textbox", FIELD);
    await userEvent.type(field, "  ");
    expect(onValueChange).not.toHaveBeenCalled();
    await userEvent.type(field, "{Enter}");
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("commits an empty name when the field is cleared", async () => {
    const onValueChange = vi.fn();
    await using screen = await render(
      <AutoDisplayNameField value="Ada" maxLength={MAX} onValueChange={onValueChange} />,
      { locale: "pt-BR" },
    );
    await userEvent.clear(screen.getByRole("textbox", FIELD));
    await userEvent.type(screen.getByRole("textbox", FIELD), "{Enter}");
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith("");
  });

  it("stops at the limit and shows the counter from eight characters before it", async () => {
    await using screen = await render(
      <AutoDisplayNameField value={NEAR_LIMIT} maxLength={MAX} onValueChange={vi.fn()} />,
      { locale: "pt-BR" },
    );
    const field = screen.getByRole("textbox", FIELD);
    await expect.element(field).toHaveAttribute("maxlength", String(MAX));
    await expect.element(screen.getByText(`${MAX - 9}/${MAX}`)).not.toBeInTheDocument();
    await userEvent.type(field, "b");
    await expect.element(screen.getByText(`${MAX - 8}/${MAX}`)).toBeVisible();
    await userEvent.type(field, "b".repeat(20));
    await expect.element(screen.getByText(`${MAX}/${MAX}`)).toBeVisible();
    await expect.element(field).toHaveValue(`${NEAR_LIMIT}${"b".repeat(9)}`);
  });

  it("shows a placeholder for disagreeing environments", async () => {
    await using screen = await render(
      <AutoDisplayNameField value={null} maxLength={MAX} onValueChange={vi.fn()} />,
      { locale: "pt-BR" },
    );
    await expect
      .element(screen.getByRole("textbox", FIELD))
      .toHaveAttribute("placeholder", "Misto");
  });
});
