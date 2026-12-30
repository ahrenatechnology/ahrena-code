import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect } from "e2e";

import { runPromise, test, WEB } from "./t3.ts";

test(
  "Ahrena memory reports runtime availability after restart and reactivation",
  WEB,
  async ({ t3, screen }) => {
    // Select the expectation independently of the observed state. Provision the runtime separately.
    const mode = (await runPromise(HostProcess.Environment)).T3_SCENARIO_OWNED_MEMORY ?? "ready";
    if (mode !== "runtime_unavailable" && mode !== "ready") {
      throw new Error("T3_SCENARIO_OWNED_MEMORY must be runtime_unavailable or ready");
    }

    await t3.project("demo");
    await t3.open("/settings/general");
    await screen.getByLabel("Language", { exact: true }).tap();
    await screen.getByText("Português (Brasil)", { exact: true }).tap();
    await screen.getByText("Integrações", { exact: true }).tap();
    const openSettings = screen.getByRole("button", "Abrir configurações da memória");
    await openSettings.tap();

    const memory = screen.getByRole("region", "Memória do Ahrena");
    const status = memory.getByRole("status", "Estado");
    const restart = memory.getByRole("button", "Reiniciar");
    const expectRuntime = async () => {
      if (mode === "ready") {
        await expect(status).toHaveText("Em execução");
      } else {
        await expect(status).toHaveText("Falha");
        await expect(memory.getByRole("alert")).toHaveText(
          "O serviço de memória está indisponível.",
        );
      }
      await expect(restart).toBeVisible();
    };

    await expectRuntime();
    await expect(memory.getByRole("group", "Reinícios")).toHaveText(/^[0-9.]+$/);

    await restart.tap();
    if (mode === "ready") {
      await expect(memory.getByText("Memória reiniciada.", { exact: true })).toBeVisible();
    }
    await expectRuntime();

    await memory.getByRole("button", "Desligar").tap();
    await expect(status).toHaveText("Desligada");
    await expect(memory).toContainText("Os dados salvos foram mantidos.");

    await t3.open("/settings/services");
    await openSettings.tap();
    await expect(status).toHaveText("Desligada");
    await memory.getByRole("button", "Reativar").tap();
    await expectRuntime();
  },
);
