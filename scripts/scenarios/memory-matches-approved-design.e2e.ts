// Red until each Memory section follows its approved wireframe.
import { expect } from "e2e";

import { test, WEB } from "./t3.ts";

test(
  "#1348/AC-1 #1348/AC-2 Memory sections follow the approved wireframe",
  WEB,
  async ({ t3, app, screen }) => {
    const project = await t3.project("demo");
    await t3.thread({ project, title: "First work", messages: ["First start"] });
    const memory = screen.getByRole("dialog", "Memory", { exact: true });
    const button = (name: string) => memory.getByRole("button", name, { exact: true });

    await t3.open("/memory");
    await expect(memory).toBeVisible();
    await button("Project").tap();
    await button("Pages").tap();
    await button("New page").first().tap();
    const create = screen.getByRole("dialog", "New page", { exact: true });
    await create.getByRole("radio", /^Project/).tap();
    await create.getByRole("textbox", "Title", { exact: true }).fill("Keep the cart");
    await create.getByRole("textbox", "Content", { exact: true }).fill("A failed checkout.");
    await create.getByRole("button", "Save", { exact: true }).tap();
    await memory.getByText("Keep the cart", { exact: true }).first().tap();
    await expect(button("Edit")).toBeVisible();
    await app.screenshot("pages");

    // Capture every section before asserting, so base and head pair up section by section.
    for (const section of ["Graph", "Overview", "Review", "Sources", "Activity", "Settings"]) {
      await button(section).first().tap();
      await expect(memory.getByRole("heading").first()).toBeVisible();
      await app.screenshot(section.toLowerCase());
    }

    // Overview: a status row, the counts with their way in, Recent and the neighbourhood.
    await button("Overview").tap();
    await expect(memory.getByRole("region", "Recent", { exact: true })).toBeVisible();
    await expect(
      memory.getByRole("region", "Neighborhood of the most recent page", { exact: true }),
    ).toBeVisible();
    await expect(memory.getByRole("searchbox", "Search memory")).toHaveCount(0);

    // Search moved to Pages and stays one click away.
    await button("View all").tap();
    await expect(memory.getByRole("searchbox", "Search memory")).toBeVisible();

    // Sources: one card per source, each with its own way to import.
    await button("Sources").tap();
    await expect(memory.getByRole("region", "Ahrena conversations", { exact: true })).toBeVisible();

    // Activity: each section says what it records.
    await button("Activity").tap();
    await expect(
      memory.getByText("What agents looked up in memory.", { exact: true }),
    ).toBeVisible();
    await expect(memory.getByText("What reached the provider.", { exact: true })).toBeVisible();
  },
);
