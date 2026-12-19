/// <reference lib="dom" />
import { expect } from "e2e";

import { auditAccessibility, type AxeAllowance } from "./axe.ts";
import { test, WEB } from "./t3.ts";

// Present today with or without tags: the same sets come back from a list of untagged rows and from a plain text search.
const ROW_LIST_VIOLATIONS: ReadonlyArray<AxeAllowance> = [
  { rule: "label-content-name-mismatch", selector: "a" },
  { rule: "label-content-name-mismatch", selector: '[data-testid="sidebar-row-card"]' },
  { rule: "label-content-name-mismatch", selector: 'div[aria-label$=", demo"]' },
  { rule: "label-content-name-mismatch", selector: 'button[aria-label^="New thread in "]' },
  { rule: "label-content-name-mismatch", selector: ".ahrena-agent-trigger" },
  { rule: "nested-interactive", selector: '[data-testid="sidebar-row-card"]' },
  { rule: "nested-interactive", selector: 'div[aria-label$=", demo"]' },
];
const SEARCH_RESULTS_VIOLATIONS: ReadonlyArray<AxeAllowance> = [
  { rule: "aria-required-children", selector: "#sidebar-thread-search-results" },
  { rule: "aria-required-parent", selector: "#sidebar-thread-search-result-0" },
  { rule: "nested-interactive", selector: "#sidebar-thread-search-result-0" },
  { rule: "label-content-name-mismatch", selector: "a" },
  { rule: "label-content-name-mismatch", selector: "#sidebar-thread-search-result-0" },
  { rule: "label-content-name-mismatch", selector: 'button[aria-label^="New thread in "]' },
  { rule: "label-content-name-mismatch", selector: ".ahrena-agent-trigger" },
  { rule: "listitem", selector: ".mt-2" },
  { rule: "listitem", selector: ".\\[content-visibility\\:auto\\]" },
];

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
    expect(await auditAccessibility(browser, "html")).toEqual([]);
    await screen.getByRole("button", "Done", { exact: true }).tap();
    await expect(chip).toBeVisible();

    await browser.reload();
    await expect(chip).toBeVisible();
    expect(await auditAccessibility(browser, "html", ROW_LIST_VIOLATIONS)).toEqual([]);
    const pathBefore = await browser.evaluate(() => location.pathname);

    await chip.tap();
    await expect(search).toHaveValue("#cliente-x");
    await expect(row("Review the checkout")).toBeVisible();
    await expect(row("Other work")).toBeHidden();
    expect(await browser.evaluate(() => location.pathname)).toBe(pathBefore);
    await app.screenshot("search-by-tag");
    expect(await auditAccessibility(browser, "html", SEARCH_RESULTS_VIOLATIONS)).toEqual([]);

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
