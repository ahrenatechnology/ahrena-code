// oxlint-disable effecttsgo/node-builtin-import -- The scenario writes the files it uploads.
// Settings, custom avatar upload: preview, apply, discard, remove, refuse. Red until it exists.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import { enableAgents, resetAvatars, storedSetting } from "./agent-avatar-style-fixture.ts";
import { makeState, test, WEB } from "./t3.ts";

// One transparent pixel.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

test(
  "A custom avatar is previewed, applied, discarded, removed and refused when invalid",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await enableAgents(app.baseUrl!);
    await resetAvatars(app.baseUrl!);
    try {
      const project = await makeState(T3_HOME).state.project("avatar-upload");
      const image = NodePath.join(project, "mine.png");
      const document = NodePath.join(project, "notes.pdf");
      await NodeFSP.writeFile(image, PNG);
      await NodeFSP.writeFile(document, "%PDF");

      await t3.open("/settings/labs", { language: "pt-BR" });
      await screen.getByRole("button", "Entendi").tap();
      await screen.getByLabel("Estilo dos avatares", { exact: true }).tap();
      await screen.getByRole("option", "Custom").tap();
      await expect.poll(() => storedSetting("agentAvatarStyle")).toBe("custom");

      const upload = screen.getByRole("button", "Enviar imagem para Athena");
      const remove = screen.getByRole("button", "Remover imagem de Athena");
      const use = screen.getByRole("button", "Usar esta imagem");
      const row = '[data-agent-avatar="athena"]';
      const choose = (file: string) =>
        browser.locator(`${row} input[type="file"]`).setInputFiles(file);
      const shown = browser.locator(`${row} img`).first();

      // Without an upload the agent shows its Personagens image.
      await expect(upload).toBeVisible();
      await expect(shown).toHaveAttribute("src", /agents\/cartoon\/athena\.jpg$/);
      await expect(remove).toHaveCount(0);
      await app.screenshot("custom-empty");

      await choose(document);
      await expect(screen.getByText(/notes\.pdf não é uma imagem PNG, JPEG ou WebP/)).toBeVisible();
      await expect(use).toHaveCount(0);
      await expect(shown).toHaveAttribute("src", /agents\/cartoon\/athena\.jpg$/);

      await choose(image);
      await expect(use).toBeVisible();
      await app.screenshot("preview");
      await screen.getByRole("button", "Descartar").tap();
      await expect(shown).toHaveAttribute("src", /agents\/cartoon\/athena\.jpg$/);

      await choose(image);
      await use.tap();
      await expect(shown).toHaveAttribute("src", /^blob:/);
      await expect(remove).toBeVisible();
      await app.screenshot("applied");

      await remove.tap();
      await expect(shown).toHaveAttribute("src", /agents\/cartoon\/athena\.jpg$/);

      // AC-6: Auto's row is the existing Auto icon. It shows under Custom only, else Mentor.
      const auto = '[data-agent-avatar="auto"]';
      const autoShown = browser.locator(`${auto} img`).first();
      await expect(autoShown).toHaveAttribute("src", /agents\/cartoon\/auto-character\.jpg$/);
      await browser.locator(`${auto} input[type="file"]`).setInputFiles(image);
      await use.tap();
      await expect(autoShown).toHaveAttribute("src", /^blob:/);
      await expect.poll(async () => (await storedSetting("autoIconRevision")) ?? "").not.toBe("");
      await screen.getByLabel("Estilo dos avatares", { exact: true }).tap();
      await screen.getByRole("option", "Animais").tap();
      const strip = '[aria-label="Prévia do estilo"]';
      await expect(
        browser.locator(`${strip} img[src$="agents/animal/auto-animal.jpg"]`),
      ).toHaveCount(1);
      await expect(browser.locator(`${strip} img[src^="blob:"]`)).toHaveCount(0);
      // The Auto icon row keeps showing the stored icon.
      await expect(screen.getByRole("img", "Ícone do Auto")).toHaveAttribute("src", /^blob:/);
    } finally {
      await resetAvatars(app.baseUrl!);
    }
  },
);
