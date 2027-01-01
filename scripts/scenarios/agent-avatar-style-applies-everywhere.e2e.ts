// Settings, avatar style: default, live switch and persistence. Red until the setting exists.
// Sidebar subagent rows and the relationship icon are not covered: both need a delegation, and
// fixtures/auto-coordination-agent.mjs no longer parses the Auto routing prompt. For the same
// reason Auto is asserted in the Settings preview strip only, not on an Auto thread.
import { FRAMEWORK_REVISION } from "@t3tools/contracts";
import { expect } from "e2e";

import { T3_HOME } from "../e2e.config.ts";
import {
  enableAgents,
  launchThread,
  resetAvatars,
  storedSetting,
} from "./agent-avatar-style-fixture.ts";
import { makeState, test, WEB } from "./t3.ts";

const ATHENA = {
  id: "ahrena-engineering-development:athena",
  revision: FRAMEWORK_REVISION,
} as const;

// Runs in the page: every agent portrait on screen, by the folder it comes from.
const portraits = () =>
  Array.from(document.querySelectorAll("img"), (img) => img.getAttribute("src") ?? "").filter(
    (src) => src.includes("agents/"),
  );

test(
  "The avatar style picked in Settings changes every agent avatar at once and is kept",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await enableAgents(app.baseUrl!);
    await resetAvatars(app.baseUrl!);
    try {
      const project = await makeState(T3_HOME).state.project("avatar-style");
      const athena = await launchThread(
        app.baseUrl!,
        project,
        ATHENA,
        "Delegated task node: concluído",
      );
      const open = (target: string | { readonly threadId: string }) =>
        t3.open(target, { language: "pt-BR" });
      const openLabs = async () => {
        await open("/settings/labs");
        await screen.getByRole("button", "Entendi").tap();
      };
      const style = () => screen.getByLabel("Estilo dos avatares", { exact: true });
      const pick = async (option: string) => {
        await style().tap();
        await screen.getByRole("option", option).tap();
        await expect(style()).toHaveText(option);
      };
      const expectOnly = async (folder: "cartoon" | "animal") => {
        await expect
          .poll(async () => {
            const found = await browser.evaluate(portraits);
            return found.length > 0 && found.every((src) => src.includes(`agents/${folder}/`));
          })
          .toBe(true);
      };
      // AC-6: Auto follows the style, whatever its display name is.
      const expectAuto = (image: string) =>
        expect(
          browser.locator(`[aria-label="Prévia do estilo"] img[src$="agents/${image}.jpg"]`),
        ).toHaveCount(1);
      const expectSurfaces = async (folder: "cartoon" | "animal") => {
        const coordinator = browser.locator('[aria-label="Agente coordenador: Athena"] img');
        await expect(coordinator).toHaveAttribute(
          "src",
          new RegExp(`agents/${folder}/athena\\.jpg$`),
        );
        await expect(
          browser.locator('[aria-label="Abrir prateleira de agentes"] img'),
        ).toHaveAttribute("src", new RegExp(`agents/${folder}/athena\\.jpg$`));
        await screen.getByLabel("Abrir prateleira de agentes", { exact: true }).tap();
        await screen.getByRole("dialog", "Prateleira de agentes").waitFor();
        // Cards and detail panel.
        await expectOnly(folder);
        await app.screenshot(`shelf-${folder}`);
        await browser.keyboard.press("Escape");
      };

      // AC-1: the setting exists and starts at Personagens.
      await openLabs();
      await expect(style()).toHaveText("Personagens");
      await app.screenshot("default");
      await expectAuto("cartoon/auto-character");
      await style().tap();
      await expect(screen.getByRole("option")).toHaveCount(3);
      await browser.keyboard.press("Escape");

      await open(athena);
      await expectSurfaces("cartoon");

      // AC-2: switching changes the avatars without a reload.
      await browser.evaluate(() => {
        Object.assign(window, { noReload: true });
        return true;
      });
      await screen.getByRole("button", "Configurações").tap();
      await screen.getByRole("button", "Labs").tap();
      await screen.getByRole("button", "Entendi").tap();
      await pick("Animais");
      // AC-4: every agent with an animal shows it; the preview strip follows.
      await expectOnly("animal");
      await expectAuto("animal/auto-animal");
      await app.screenshot("animals-picked");
      // Settings is a dialog over the thread.
      await browser.keyboard.press("Escape");
      await expectSurfaces("animal");
      expect(await browser.evaluate(() => "noReload" in window)).toBe(true);
      // AC-3: the choice is stored and read back on a fresh load.
      await expect.poll(() => storedSetting("agentAvatarStyle")).toBe("animals");
      await openLabs();
      await expect(style()).toHaveText("Animais");
      await pick("Personagens");
      await open(athena);
      await expectSurfaces("cartoon");
    } finally {
      await resetAvatars(app.baseUrl!);
    }
  },
);
