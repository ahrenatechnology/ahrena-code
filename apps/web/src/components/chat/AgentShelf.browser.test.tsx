import { DEFAULT_FRAMEWORK_AGENT, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent, type Locator } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import type { Thread } from "../../types";
import { render, type Screen } from "../../../test/render";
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

const openShelf = async (screen: Screen) => {
  await page.viewport(1280, 800);
  await userEvent.click(screen.getByRole("button", { name: "Abrir prateleira de agentes" }));
  return page.getByRole("dialog");
};

const openSkills = async (screen: Screen) => {
  const dialog = await openShelf(screen);
  await userEvent.click(dialog.getByRole("button", { name: "Skills", exact: true }));
  return dialog;
};

// A skill card is named by the whole skill name while it shows the name cut in the middle.
const SKILL_CARD_NAME_IS_THE_SKILL = {
  rule: "label-content-name-mismatch",
  selector: 'button[aria-describedby$="-loaders"]',
};

// A clicked card keeps the pointer, and its hover background is not the resting state audited here.
const audit = async (dialog: Locator) => {
  await userEvent.hover(dialog.getByRole("heading", { level: 2 }));
  return auditAccessibility(dialog.element(), [SKILL_CARD_NAME_IS_THE_SKILL]);
};

const listed = (panel: Locator) =>
  panel
    .getByRole("listitem")
    .elements()
    .map((item) => item.textContent)
    .toSorted();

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

  it("groups the skills by specialty in pt-BR and searches them (#705/AC-2)", async () => {
    await using screen = await render(shelf(), { locale: "pt-BR" });
    const dialog = await openSkills(screen);
    await expect
      .element(
        dialog.getByText("Veja as skills de cada especialidade e quais agentes carregam cada uma."),
      )
      .toBeVisible();
    const skills = dialog.getByRole("group", { name: "Skills por especialidade" });
    for (const specialty of [/^AWS/, /^Banco de dados/, /^Engenharia/]) {
      await expect
        .element(skills.getByRole("heading", { name: specialty, level: 3 }))
        .toBeInTheDocument();
    }
    await expect
      .element(skills.getByRole("button", { name: /^designing-on-aws/ }))
      .toMatchTextContent("1 agente");

    const search = dialog.getByRole("textbox", {
      name: "Buscar skills, especialidades ou agentes",
    });
    await userEvent.fill(search, "kubernetes");
    await expect.element(dialog.getByText("Nenhuma skill encontrada")).toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Limpar pesquisa" }));
    await expect
      .element(skills.getByRole("button", { name: /^designing-on-aws/ }))
      .toBeInTheDocument();
  });

  it("lists the agents that load the selected skill (#705/AC-3)", async () => {
    await using screen = await render(shelf(), { locale: "pt-BR" });
    const dialog = await openSkills(screen);
    const skills = dialog.getByRole("group", { name: "Skills por especialidade" });
    const panel = dialog.getByRole("complementary");

    const always = skills.getByRole("button", { name: /^reading-the-component-map/ });
    await expect.element(always).toMatchTextContent("8 agentes");
    await userEvent.click(always);
    await expect.element(always).toHaveAttribute("aria-pressed", "true");
    await expect.element(panel.getByText("Skill selecionada")).toBeVisible();
    await expect
      .element(panel.getByRole("heading", { name: "reading-the-component-map" }))
      .toBeVisible();
    await expect.element(panel.getByText("Sempre · 8")).toBeVisible();
    expect(listed(panel)).toEqual([
      "Apollo",
      "Athena",
      "Chronos",
      "Clio",
      "Daedalus",
      "Iris",
      "Janus",
      "Mnemosyne",
    ]);
    expect(await audit(dialog)).toEqual([]);

    await userEvent.click(skills.getByRole("button", { name: /^writing-terraform/ }));
    await expect.element(panel.getByText("Conforme o trabalho · 7")).toBeVisible();
    expect(listed(panel)).toEqual([
      "Apollo",
      "Chronos",
      "Clio",
      "Erodos",
      "Helios",
      "Iris",
      "Mnemosyne",
    ]);

    const unloaded = skills.getByRole("button", { name: /^configuring-github-capabilities/ });
    await expect.element(unloaded).toMatchTextContent("Nenhum agente carrega esta skill");
    await userEvent.click(unloaded);
    await expect.element(panel.getByText("Nenhum agente carrega esta skill")).toBeVisible();
    expect(listed(panel)).toEqual([]);

    await page.viewport(390, 800);
    await expect.element(skills).not.toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Voltar às skills" }));
    await userEvent.click(always);
    await expect.element(skills).not.toBeInTheDocument();
    await expect
      .element(panel.getByRole("heading", { name: "reading-the-component-map" }))
      .toBeVisible();
    await userEvent.click(dialog.getByRole("button", { name: "Voltar às skills" }));
    await expect.element(panel).not.toBeInTheDocument();
    await expect.element(always).toHaveFocus();
  });

  it("lists the skills of the selected agent (#705/AC-3)", async () => {
    await using screen = await render(shelf(), { locale: "pt-BR" });
    const dialog = await openShelf(screen);
    const panel = dialog.getByRole("complementary");
    await expect
      .element(
        panel.getByText("O Auto não tem skills próprias. Cada etapa usa as do agente escolhido."),
      )
      .toBeInTheDocument();

    await userEvent.click(dialog.getByRole("button", { name: /^Apollo/ }));
    await expect.element(panel.getByText("20 skills")).toBeInTheDocument();
    await expect.element(panel.getByText("Sempre · 5")).toBeInTheDocument();
    await expect.element(panel.getByText("Conforme o trabalho · 15")).toBeInTheDocument();
    expect(listed(panel)).toHaveLength(20);
    expect(listed(panel)).toContain("building-backend-inside-out");
    expect(listed(panel)).toContain("writing-typescript");
    expect(await audit(dialog)).toEqual([]);

    await userEvent.click(dialog.getByRole("button", { name: /^Ahrena · compatibilidade/ }));
    await expect
      .element(panel.getByText("Sem um papel Ahrena, não há skills de agente para listar."))
      .toBeInTheDocument();
    expect(listed(panel)).toEqual([]);
  });
});
