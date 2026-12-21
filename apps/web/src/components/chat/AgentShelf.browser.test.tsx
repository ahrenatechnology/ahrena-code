import { DEFAULT_FRAMEWORK_AGENT, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import type { Thread } from "../../types";
import { render } from "../../../test/render";
import { AgentShelf } from "./AgentShelf";

const environmentId = EnvironmentId.make("environment-agent-shelf");
const autoThread = { agentSelection: DEFAULT_FRAMEWORK_AGENT } as Thread;

const shelf = (autoName?: string) => (
  <AgentShelf
    environmentId={environmentId}
    projectId={null}
    thread={autoThread}
    target={{ environmentId, threadId: ThreadId.make("auto-thread") }}
    routeKind="server"
    provider="codex"
    busy={false}
    compact={false}
    {...(autoName === undefined ? {} : { autoName })}
  />
);

describe("AgentShelf", () => {
  it("names Auto with the fallback when no name is given", async () => {
    await using screen = await render(shelf(), { locale: "pt-BR" });
    const trigger = screen.getByRole("button", { name: "Abrir prateleira de agentes" });
    await expect.element(trigger).toHaveTextContent("Agentes· Ahrena Auto");
    await userEvent.click(trigger);
    await userEvent.click(page.getByRole("button", { name: "Ver prompt do agente" }));
    await expect
      .element(page.getByText("Ahrena Auto · global instructions", { exact: false }))
      .toBeVisible();
  });

  it("names Auto with the given name in the trigger, the card, the aside and the prompt source", async () => {
    await using screen = await render(shelf("Ada"), { locale: "pt-BR" });
    const trigger = screen.getByRole("button", { name: "Abrir prateleira de agentes" });
    await expect.element(trigger).toHaveTextContent("Agentes· Ada");
    await expect.element(trigger).not.toHaveTextContent("Ahrena Auto");
    await userEvent.click(trigger);
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByRole("heading", { name: "Ada", level: 3 })).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: /^Ada Escolhe/ }))
      .toHaveAttribute("aria-pressed", "true");
    await userEvent.click(page.getByRole("button", { name: "Ver prompt do agente" }));
    await expect
      .element(page.getByText("Ada · global instructions", { exact: false }))
      .toBeVisible();
    await expect
      .element(page.getByText("Ahrena Auto · global instructions", { exact: false }))
      .not.toBeInTheDocument();
  });
});
