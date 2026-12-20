// oxlint-disable effecttsgo/node-builtin-import -- The scenario reads the server's settings file.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  CommandId,
  DEFAULT_FRAMEWORK_AGENT,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { expect } from "e2e";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { T3_HOME } from "../e2e.config.ts";
import { auditAccessibility } from "./axe.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

// Wireframe: docs/wireframes/auto-display-name.md (approved by Fernando on 2026-12-20).
// Red until the web layers put the "Nome do Auto" row in Settings > Labs > Beta and make the
// composer control, the agent shelf and the sidebar coordinator read the resolved name.

const settingsPath = NodePath.join(T3_HOME, "userdata/settings.json");
const BETA_SECTION = "section#beta";
const DEFAULT_NAME = "Ahrena Auto";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const storedName = async (): Promise<unknown> => {
  const settings: unknown = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8"));
  return isRecord(settings) ? settings["autoDisplayName"] : undefined;
};

const enableAuto = (baseUrl: string) =>
  runPromise(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fixture = yield* path.fromFileUrl(
        new URL("./fixtures/auto-coordination-agent.mjs", import.meta.url),
      );
      const rpc = yield* rpcClient(T3_HOME, baseUrl);
      yield* rpc["server.updateSettings"]({
        patch: { frameworkAgentCatalogEnabled: true, frameworkAutoEnabled: true },
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: ProviderInstanceId.make("autoFixture"),
          instance: {
            driver: ProviderDriverKind.make("acpRegistry"),
            displayName: "Auto boundary fixture",
            enabled: true,
            config: { source: "local", commandPath: process.execPath, commandArgs: [fixture] },
          },
        },
      });
    }).pipe(Effect.scoped),
  );

const launchAutoThread = (baseUrl: string, project: string) =>
  runPromise(
    Effect.gen(function* () {
      const id = ThreadId.make(`auto-name-${yield* Clock.currentTimeMillis}`);
      const rpc = yield* rpcClient(T3_HOME, baseUrl);
      const snapshot = yield* rpc["orchestration.getArchivedShellSnapshot"]({});
      const projectId = snapshot.projects.find((p) => p.workspaceRoot === project)!.id;
      yield* rpc["orchestration.launchThread"]({
        commandId: CommandId.make(`launch:${id}`),
        threadId: id,
        projectId,
        title: "Coordenação do Auto",
        modelSelection: {
          instanceId: ProviderInstanceId.make("autoFixture"),
          model: "auto-fixture",
        },
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId: MessageId.make(`message:${id}`),
          text: "desculpe, onde paramos aqui?",
          attachments: [],
        },
      });
      return { threadId: id };
    }).pipe(Effect.scoped),
  );

test(
  "The Auto display name is set in Settings, shown on every surface, kept after a reload and cleared back to Ahrena Auto",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await enableAuto(app.baseUrl!);
    const project = await makeState(T3_HOME).state.project("auto-display-name", {
      "README.md": "Auto display name scenario.\n",
    });
    const thread = await launchAutoThread(app.baseUrl!, project);

    // The screen text is pt-BR, as the wireframe's copy is.
    const open = (target: string | { readonly threadId: string }) =>
      t3.open(target, { language: "pt-BR" });
    // Opening a page with a language replaces the device's client settings, so Labs asks again, and its page
    // stays inert until the person acknowledges that its features are unfinished.
    const openLabs = async () => {
      await open("/settings/labs");
      await screen.getByRole("button", "Entendi").tap();
      await expect(screen.getByLabel("Personalidade do Auto", { exact: true })).toBeVisible();
    };

    // Every surface that shows Auto, in the chat of an Auto thread.
    const expectSurfaces = async (name: string) => {
      await open(thread);
      await screen.getByLabel("Abrir prateleira de agentes", { exact: true }).waitFor({
        timeout: 60000,
      });
      await expect(screen.getByLabel("Abrir prateleira de agentes", { exact: true })).toHaveText(
        new RegExp(`Agentes · ${name}$`),
      );
      await expect(screen.getByLabel(`Agente coordenador: ${name}`, { exact: true })).toBeVisible();
      await screen.getByLabel("Abrir prateleira de agentes", { exact: true }).tap();
      const shelf = screen.getByRole("dialog", "Prateleira de agentes");
      await expect(shelf.getByRole("button", new RegExp(`^${name}`))).toBeVisible();
      await expect(shelf.getByRole("heading", name)).toBeVisible();
      await shelf.getByRole("button", "Ver prompt do agente").tap();
      await expect(
        screen.getByText(`${name} · global instructions`, { exact: false }).first(),
      ).toBeVisible();
      await app.screenshot(`surfaces-${name.toLowerCase().replaceAll(" ", "-")}`);
    };

    // Default: nothing set, every surface says Ahrena Auto.
    await expectSurfaces(DEFAULT_NAME);

    // Set the name: a field below the Ahrena Auto toggle, placeholder is the default.
    await openLabs();
    const field = screen.getByLabel("Nome do Auto", { exact: true });
    await expect(field).toBeVisible();
    await expect(field).toHaveValue("");
    await expect(field).toHaveAttribute("placeholder", DEFAULT_NAME);
    await expect(field).toHaveAttribute("maxlength", "40");
    await app.screenshot("field-empty-placeholder");
    expect(await auditAccessibility(browser, BETA_SECTION)).toEqual([]);

    await field.fill("  Ada  ");
    await field.press("Enter");
    await expect(field).toHaveValue("Ada");
    await expect.poll(storedName).toBe("Ada");
    await app.screenshot("field-filled-ada");

    // Kept after a reload: the row reads the server value again.
    await openLabs();
    await expect(screen.getByLabel("Nome do Auto", { exact: true })).toHaveValue("Ada");

    await expectSurfaces("Ada");

    // Clear: an empty field is stored as the default and every surface falls back.
    await openLabs();
    const stored = screen.getByLabel("Nome do Auto", { exact: true });
    await expect(stored).toHaveValue("Ada");
    await stored.tap();
    await browser.keyboard.press("Control+a");
    await browser.keyboard.press("Backspace");
    await browser.keyboard.press("Enter");
    // The server leaves a value equal to its default out of the file.
    await expect.poll(async () => (await storedName()) ?? "").toBe("");
    await expect(stored).toHaveValue("");
    await expectSurfaces(DEFAULT_NAME);

    // Settings search finds the field.
    await openLabs();
    await browser.keyboard.press("Control+k");
    await screen
      .getByRole("combobox", "Pesquisar comandos, projetos e threads...")
      .fill("Nome do Auto");
    await expect(screen.getByRole("option", /Nome do Auto/).first()).toBeVisible();
    await app.screenshot("settings-search-finds-field");
  },
);
