/// <reference lib="dom" />
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "A chat's tag shows in its row and filters the sidebar search",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    await t3.thread({ project, title: "Review the checkout", messages: ["first"] });
    await t3.thread({ project, title: "Other work", messages: ["first"] });
    await t3.open();

    const row = (title: string) => browser.locator("[data-sidebar-row]").filter({ hasText: title });
    const openTags = async (title: string) => {
      await row(title).waitFor();
      await browser.evaluate((title) => {
        const target = Array.from(document.querySelectorAll("[data-sidebar-row]")).find((element) =>
          element.textContent?.includes(title),
        );
        if (!target) throw new Error(`No sidebar row for ${title}`);
        const bounds = target.getBoundingClientRect();
        target.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            composed: true,
            button: 2,
            clientX: bounds.x + bounds.width / 2,
            clientY: bounds.y + bounds.height / 2,
          }),
        );
        return null;
      }, title);
      await screen.getByRole("menuitem", "Tags…", { exact: true }).tap();
    };
    const chip = screen.getByRole("button", "Show chats tagged cliente-x", { exact: true });
    const search = screen.getByRole("combobox", "Search threads");

    await openTags("Review the checkout");
    await screen.getByRole("textbox", "Add a tag").fill("cliente-x");
    await screen.getByRole("textbox", "Add a tag").press("Enter");
    await expect(screen.getByRole("list", "Tags").getByText("cliente-x")).toBeVisible();
    await app.screenshot("tag-editor-with-tag");
    await screen.getByRole("button", "Done", { exact: true }).tap();
    await expect(chip).toBeVisible();

    await browser.reload();
    await expect(chip).toBeVisible();
    const pathBefore = await browser.evaluate(() => location.pathname);

    await chip.tap();
    await expect(search).toHaveValue("#cliente-x");
    await expect(row("Review the checkout")).toBeVisible();
    await expect(row("Other work")).toBeHidden();
    expect(await browser.evaluate(() => location.pathname)).toBe(pathBefore);
    await app.screenshot("search-by-tag");

    await search.fill("#nao-existe");
    await expect(screen.getByText("No chats tagged", { exact: false })).toBeVisible();
    await expect(screen.getByText("Tags in use", { exact: true })).toBeVisible();
    await app.screenshot("search-by-missing-tag");

    await search.fill("Other");
    await expect(row("Other work")).toBeVisible();
    await expect(row("Review the checkout")).toBeHidden();

    await search.fill("");
    await openTags("Review the checkout");
    await screen.getByRole("button", "Remove tag cliente-x", { exact: true }).tap();
    await expect(screen.getByRole("list", "Tags").getByText("cliente-x")).toBeHidden();
    await screen.getByRole("button", "Done", { exact: true }).tap();
    await expect(chip).toBeHidden();
  },
);
