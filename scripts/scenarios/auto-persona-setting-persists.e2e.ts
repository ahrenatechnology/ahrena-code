// @effect-diagnostics nodeBuiltinImport:off -- The scenario reads the server's settings file.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { test, WEB } from "./t3.ts";

const settingsPath = NodePath.join(T3_HOME, "userdata/settings.json");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const storedPersona = async (): Promise<unknown> => {
  const settings: unknown = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8"));
  return isRecord(settings) ? settings["autoPersona"] : undefined;
};

test(
  "The Auto persona setting defaults to neutral and keeps the persona picked",
  WEB,
  async ({ t3, app, screen }) => {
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

    await trigger.tap();
    const options = screen.getByRole("option");
    await expect(options).toHaveCount(3);
    await expect(options.nth(0)).toHaveText("Neutro");
    await expect(options.nth(1)).toHaveText("Product Manager");
    await expect(options.nth(2)).toHaveText("Tech Lead");
    await app.screenshot("open-list");

    await options.nth(2).tap();
    await expect(trigger).toHaveText("Tech Lead");
    await app.screenshot("tech-lead-picked");
    await expect.poll(storedPersona).toBe("delivery");

    await t3.open("/settings/labs");
    await expect(screen.getByLabel("Personalidade do Auto", { exact: true })).toHaveText(
      "Tech Lead",
    );
  },
);
