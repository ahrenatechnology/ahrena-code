import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test("A memory page is created, found by search and reopened", WEB, async ({ t3, app, screen }) => {
  await t3.project("demo");
  await t3.open("/memory");

  await screen.getByRole("button", "New page", { exact: true }).tap();
  const create = screen.getByRole("dialog", "New page", { exact: true });
  await create.getByRole("textbox", "Title", { exact: true }).fill("Keep the cart");
  await create.getByRole("textbox", "Content", { exact: true }).fill("A failed checkout.");
  await create.getByRole("button", "Save", { exact: true }).tap();
  await expect(create).toBeHidden();

  await screen.getByRole("searchbox", "Search memory").fill("failed checkout");
  await expect(screen.getByText("Search results", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Keep the cart Global", { exact: true }).tap();

  const page = screen.getByRole("article", "Keep the cart", { exact: true });
  await expect(page).toContainText("A failed checkout.");
  await app.screenshot("reopened");
});
