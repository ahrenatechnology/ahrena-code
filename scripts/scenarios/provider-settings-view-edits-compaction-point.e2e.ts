import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";

import { T3_HOME } from "../e2e.config.ts";
import { auditAccessibility } from "./axe.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

// Page-level accessibility check over the assembled sheet, run in the page so it sees the real
// composition (the per-component checks cannot): a named dialog, a name on every control and
// row, unique ids, and focus held inside the sheet. It returns the violations it found.
function auditSheet(): ReadonlyArray<string> {
  const found: Array<string> = [];
  const sheet = document.querySelector('[role="dialog"][data-slot="sheet-popup"]');
  if (!sheet) return ["no sheet dialog"];
  const nameOf = (node: Element): string => {
    const label = node.getAttribute("aria-label");
    if (label) return label.trim();
    const by = node.getAttribute("aria-labelledby");
    if (by) {
      return by
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" ")
        .trim();
    }
    const labels = (node as HTMLInputElement).labels;
    const fromLabel = labels ? Array.from(labels, (l) => l.textContent ?? "").join(" ") : "";
    return (fromLabel || node.textContent || "").trim();
  };
  if (nameOf(sheet) === "") found.push("the sheet dialog has no accessible name");
  if (sheet.querySelectorAll("h1, h2, h3, [role=heading]").length === 0) found.push("no heading");
  for (const control of sheet.querySelectorAll("button, input, textarea, select, [role=switch]")) {
    if (nameOf(control) === "") found.push(`a ${control.tagName.toLowerCase()} has no name`);
  }
  for (const row of sheet.querySelectorAll('[data-slot="settings-row"]')) {
    if (!row.querySelector("h1, h2, h3, h4, [role=heading]")) found.push("a row has no heading");
  }
  const ids = Array.from(document.querySelectorAll("[id]"), (node) => node.id);
  for (const id of new Set(ids.filter((id, at) => ids.indexOf(id) !== at))) {
    found.push(`duplicate id ${id}`);
  }
  if (!sheet.contains(document.activeElement)) found.push("focus is outside the sheet");
  return found;
}

// Wireframe: docs/wireframes/provider-settings.md. Drives the assembled view against the real
// server: the sheet's read, its save through the editor's upsert, and the editor's own field.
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
            instanceId: ProviderInstanceId.make("claudeAgent"),
            instance: {
              driver: ProviderDriverKind.make("claudeAgent"),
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
    await t3.open("/settings/providers?instanceId=claudeAgent");

    // The list row and the editor header both carry the button; take the list row's.
    const open = screen.getByRole("button", "Ver configurações de Claude").first();
    await expect(open).toBeVisible({ timeout: 60_000 });
    await open.tap();

    // The sheet names its environment, the tab it was opened from, and has no switcher.
    const sheet = screen.getByRole("dialog", "Configurações de Claude");
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText("Ambiente", { exact: true })).toBeVisible();
    // Anchored, so the loading line "Lendo a configuração de Scenario..." cannot satisfy it.
    await expect(sheet.getByText("Scenario", { exact: true })).toBeVisible();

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

    expect(await browser.evaluate(auditSheet)).toEqual([]);
    expect(await auditAccessibility(browser, '[role="dialog"][data-slot="sheet-popup"]')).toEqual(
      [],
    );

    await compaction.getByRole("button", "Editar").tap();
    const input = sheet.getByRole("textbox", /Compactação automática após/);
    await input.fill("50000");
    await expect(sheet.getByText("Use um número entre 100.000 e 1.000.000.")).toBeVisible();
    await expect(sheet.getByRole("button", "Salvar", { exact: true })).toBeDisabled();

    await input.fill("350000");
    await sheet.getByRole("button", "Salvar", { exact: true }).tap();
    await expect(compaction.getByText("350.000 tokens", { exact: true })).toBeVisible();
    await expect(sheet.getByText(/Salvo\. Vale para novas conversas/)).toBeVisible();
    expect(await browser.evaluate(auditSheet)).toEqual([]);
    await app.screenshot("compaction-point-saved");

    // The editor's Execution section edits the same field.
    await sheet.getByRole("button", "Fechar").tap();
    // Focus goes back to the button that opened the sheet.
    await expect(open).toBeFocused();
    await expect(screen.getByRole("textbox", /Compactar automaticamente/)).toHaveValue("350000");
  },
);
