// Red until Memory is a route modal, as drawn in docs/wireframes/1045-memory-modal.html.
// Pages are written to Project scope, so this does not wait for global memory storage.
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "Memory opens as a modal from the sidebar, palette and link, and closes back",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const project = await t3.project("demo");
    const thread = await t3.thread({ project, title: "First work", messages: ["First start"] });

    const memory = screen.getByRole("dialog", "Memory", { exact: true });
    const button = (name: string) => memory.getByRole("button", name, { exact: true });
    const path = () => browser.evaluate(() => location.pathname);
    const closed = () => browser.locator("[role=dialog]").waitFor({ state: "detached" });

    await t3.open(thread);
    await screen.getByText("First start", { exact: true }).waitFor({ timeout: 30_000 });
    const threadPath = await path();

    // Sidebar: opens over the thread, on Global, and Escape goes back to it.
    await screen.getByRole("button", "Memory", { exact: true }).tap();
    await expect(memory).toBeVisible();
    await expect(button("Global")).toHaveAttribute("aria-pressed", "true");
    await expect(button("Project")).toHaveAttribute("aria-pressed", "false");
    await app.screenshot("overview");
    await browser.keyboard.press("Escape");
    await closed();
    await expect.poll(path).toBe(threadPath);

    // Command palette.
    const palette = screen.getByRole("dialog", "Command palette");
    await browser.keyboard.press("ControlOrMeta+k");
    await palette.getByRole("combobox").fill("> Open memory");
    await palette.getByText("Open memory", { exact: true }).tap();
    await expect(memory).toBeVisible();

    // Every current capability is reachable. Writing a page fills the reader, search and graph.
    await button("Project").tap();
    await button("Pages").tap();
    await expect(button("Import Markdown").first()).toBeVisible();
    await expect(button("Import knowledge").first()).toBeVisible();
    await button("New page").first().tap();
    const create = screen.getByRole("dialog", "New page", { exact: true });
    await create.getByRole("radio", /^Project/).tap();
    await create.getByRole("textbox", "Title", { exact: true }).fill("Keep the cart");
    await create.getByRole("textbox", "Content", { exact: true }).fill("A failed checkout.");
    await expect(create.getByRole("button", "Dictate content")).toBeVisible();
    await app.screenshot("editor");
    await create.getByRole("button", "Save", { exact: true }).tap();
    await memory.getByText("Keep the cart", { exact: true }).first().tap();
    await expect(button("Edit")).toBeVisible();
    await expect(button("Delete")).toBeVisible();
    await expect(button("Compare versions")).toBeVisible();
    await expect(memory.getByRole("searchbox", "Search memory")).toBeVisible();
    await expect(button("Dictate search")).toBeVisible();
    await app.screenshot("pages");

    await button("Graph").first().tap();
    await expect(button("Link list")).toBeVisible();

    await button("Activity").tap();
    await expect(memory.getByText("Retrieved pages", { exact: true })).toBeVisible();
    await expect(memory.getByText("Accepted by adapter", { exact: true })).toBeVisible();

    await button("Review").tap();
    await expect(button("Import knowledge")).toBeVisible();

    await button("Sources").tap();
    await expect(memory.getByText("Ahrena conversations", { exact: true })).toBeVisible();
    await expect(button("Import knowledge")).toBeVisible();

    await button("Overview").tap();
    await expect(memory.getByText("Versions", { exact: true })).toBeVisible();

    await button("Settings").first().tap();
    await expect(memory.getByText("Memory access", { exact: true })).toBeVisible();
    await expect(button("Restart")).toBeVisible();
    await expect(button("Turn off")).toBeVisible();
    await expect(memory.getByRole("switch", "Local embeddings")).toBeVisible();
    await expect(memory.getByRole("switch", "Semantic deduplication")).toBeVisible();
    await expect(memory.getByRole("switch", "Compress old episodes")).toBeVisible();
    await expect(memory.getByRole("combobox", "Maintenance frequency")).toBeVisible();
    await app.screenshot("settings");
    await button("Close").tap();
    await closed();
    await expect.poll(path).toBe(threadPath);

    // Deep link.
    await t3.open("/memory");
    await expect(memory).toBeVisible();
    await button("Close").tap();
    await closed();
    await expect.poll(path).not.toBe("/memory");

    // The old Settings entry opens the modal on its Settings section.
    await t3.open("/settings/memory");
    await expect(memory.getByText("Memory access", { exact: true })).toBeVisible();
  },
);
