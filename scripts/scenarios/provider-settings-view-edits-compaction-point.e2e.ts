import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { T3_HOME } from "../e2e.config.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

// Wireframe: docs/wireframes/provider-settings.md. Red until the contract layer wires the
// view: Settings > Providers has no `Ver configurações` entry yet.
test(
  "A provider's settings view names its environment and edits the compaction point",
  WEB,
  async ({ t3, app, browser, screen }) => {
    await t3.project("demo");
    await runPromise(
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const client = yield* rpcClient(T3_HOME, app.baseUrl ?? "");
        yield* client["server.updateSettings"]({
          patch: {},
          providerInstanceMutation: {
            operation: "upsert",
            instanceId: ProviderInstanceId.make("claude"),
            instance: {
              driver: ProviderDriverKind.make("claude"),
              enabled: true,
              config: {
                binaryPath: path.join(T3_HOME, "bin", "no-claude"),
                autoCompactWindow: "300000",
              },
            },
          },
        });
      }).pipe(Effect.scoped),
    );

    // The wireframe's copy is pt-BR.
    await t3.open("/settings/general");
    await screen.getByLabel("Language", { exact: true }).tap();
    await screen.getByText("Português (Brasil)", { exact: true }).tap();
    await t3.open("/settings/providers?instanceId=claude");

    // The list row and the editor header both carry the button; take the list row's.
    const open = screen.getByRole("button", "Ver configurações").first();
    await expect(open).toBeVisible({ timeout: 60_000 });
    await open.tap();

    // The sheet names its environment, the tab it was opened from, and has no switcher.
    const sheet = screen.getByRole("dialog", "Configurações de Claude");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText("Ambiente", { exact: true })).toBeVisible();
    // Anchored, so the loading line "Lendo a configuração de Este Mac..." cannot satisfy it.
    await expect(sheet.getByText(/^(Este Mac|Este dispositivo)$/)).toBeVisible();

    // The compaction point is the app's own setting: its value and source show in its own row,
    // and it is editable.
    const compaction = browser
      .locator('[role="dialog"] [data-slot="settings-row"]')
      .filter({ has: screen.getByText("Compactação automática após", { exact: true }) });
    await expect(compaction.getByText("300.000 tokens", { exact: true })).toBeVisible();
    await expect(compaction.getByText("Ajuste do app", { exact: true })).toBeVisible();

    // A provider-owned row is read-only: the Modelo row, scoped by its own label, says so
    // and offers no edit. Its source text depends on the host's files, so it is not asserted.
    const model = browser
      .locator('[role="dialog"] [data-slot="settings-row"]')
      .filter({ has: screen.getByText("Modelo", { exact: true }) });
    await expect(model.getByText("somente leitura")).toBeVisible();
    await expect(model.getByRole("button", "Editar")).toHaveCount(0);

    await compaction.getByRole("button", "Editar").tap();
    const input = sheet.getByRole("textbox", /Compactação automática após/);
    await input.fill("50000");
    await expect(sheet.getByText("Use um número entre 100.000 e 1.000.000.")).toBeVisible();
    await expect(sheet.getByRole("button", "Salvar", { exact: true })).toBeDisabled();

    await input.fill("350000");
    await sheet.getByRole("button", "Salvar", { exact: true }).tap();
    await expect(compaction.getByText("350.000 tokens", { exact: true })).toBeVisible();
    await expect(sheet.getByText(/Salvo\. Vale para novas conversas/)).toBeVisible();
    await app.screenshot("compaction-point-saved");

    // The editor's Execution section edits the same field.
    await sheet.getByRole("button", "Fechar").tap();
    await expect(screen.getByRole("textbox", /Compactar automaticamente/)).toHaveValue("350000");
  },
);
