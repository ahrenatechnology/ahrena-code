// oxlint-disable effecttsgo/node-builtin-import -- The scenario reads the server's settings file.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { auditAccessibility } from "./axe.ts";
import { test, WEB } from "./t3.ts";

const settingsPath = NodePath.join(T3_HOME, "userdata/settings.json");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const storedPersona = async (): Promise<unknown> => {
  const settings: unknown = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8"));
  return isRecord(settings) ? settings["autoPersona"] : undefined;
};

const BETA_SECTION = "section#beta";
const PERSONA_LISTBOX = '[role="listbox"]';

// Page-level check over the assembled Beta section, run in the page: names, unique ids, focus
// order after the "Ahrena Auto" row. The options render through a portal, outside the section,
// so they are read from the listbox on the document.
function auditBeta(): ReadonlyArray<string> {
  const found: Array<string> = [];
  const trigger = document.querySelector('[aria-label="Personalidade do Auto"]');
  const section = trigger?.closest("section");
  if (!trigger || !section) return ["the persona row is not inside a section"];
  const nameOf = (node: Element): string =>
    (node.getAttribute("aria-label") ?? node.textContent ?? "").trim();
  if (section.querySelectorAll("h1, h2, h3, [role=heading]").length === 0) found.push("no heading");
  const reachable = (node: Element): boolean =>
    node.getAttribute("aria-hidden") !== "true" && node.getAttribute("tabindex") !== "-1";
  for (const control of Array.from(
    section.querySelectorAll("button, input, textarea, select, [role=switch], [role=combobox]"),
  ).filter(reachable)) {
    if (nameOf(control) === "") found.push(`a ${control.tagName.toLowerCase()} has no name`);
  }
  for (const option of document.querySelectorAll('[role="listbox"] [role="option"]')) {
    if (nameOf(option) === "") found.push("a listbox option has no name");
  }
  const ids = Array.from(document.querySelectorAll("[id]"), (node) => node.id);
  for (const id of new Set(ids.filter((id, at) => ids.indexOf(id) !== at))) {
    found.push(`duplicate id ${id}`);
  }
  const focusable = Array.from(
    section.querySelectorAll("button, input, [role=switch], [role=combobox], [tabindex='0']"),
  ).filter((node) => reachable(node) && !node.hasAttribute("disabled"));
  const names = focusable.map(nameOf);
  const at = names.indexOf("Ahrena Auto");
  const handoffs = names.indexOf("Handoffs de continuação");
  const own = focusable.indexOf(trigger);
  // Only the Ahrena Auto row's own source button may sit between its switch and the persona.
  if (at < 0 || own < at || own - at > 2 || own > handoffs) {
    found.push("the persona trigger is not right after the Ahrena Auto row in focus order");
  }
  return found;
}

test(
  "The Auto persona setting defaults to neutral and keeps the persona picked",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("demo");
    await t3.open("/settings/general");
    await screen.getByLabel("Language", { exact: true }).tap();
    await screen.getByText("Português (Brasil)", { exact: true }).tap();
    await screen.getByLabel("Idioma", { exact: true }).waitFor();

    await t3.open("/settings/labs");
    const trigger = screen.getByLabel("Personalidade do Auto", { exact: true });
    await expect(trigger).toBeVisible();
    await expect(trigger).toHaveText("Neutro");
    await app.screenshot("default-neutral");
    expect(await browser.evaluate(auditBeta)).toEqual([]);
    expect(await auditAccessibility(browser, BETA_SECTION)).toEqual([]);
    await screen.getByLabel("Ahrena Auto", { exact: true }).focus();
    await browser.keyboard.press("Tab");
    await browser.keyboard.press("Tab");
    await expect(trigger).toBeFocused();

    await trigger.tap();
    const options = screen.getByRole("option");
    await expect(options).toHaveCount(3);
    await expect(options.nth(0)).toHaveText("Neutro");
    await expect(options.nth(1)).toHaveText("Product Manager");
    await expect(options.nth(2)).toHaveText("Tech Lead");
    await app.screenshot("open-list");

    expect(await browser.evaluate(auditBeta)).toEqual([]);
    expect(await auditAccessibility(browser, BETA_SECTION)).toEqual([]);
    expect(await auditAccessibility(browser, PERSONA_LISTBOX)).toEqual([]);
    await options.nth(2).tap();
    await expect(trigger).toHaveText("Tech Lead");
    await app.screenshot("tech-lead-picked");
    await expect.poll(storedPersona).toBe("delivery");

    await t3.open("/settings/labs");
    await expect(screen.getByLabel("Personalidade do Auto", { exact: true })).toHaveText(
      "Tech Lead",
    );

    await screen.getByLabel("Ahrena Auto", { exact: true }).tap();
    await expect(screen.getByLabel("Ahrena Auto", { exact: true })).not.toBeChecked();
    await expect(screen.getByLabel("Personalidade do Auto", { exact: true })).toBeEnabled();
    await app.screenshot("auto-off-persona-unchanged");
  },
);
