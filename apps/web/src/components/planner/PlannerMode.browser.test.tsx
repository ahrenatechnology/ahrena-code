import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarModeSwitch, type SidebarMode } from "../sidebar/SidebarModeSwitch";
import { PlannerPlaceholderPage } from "./PlannerPlaceholderPage";
import { PlannerSectionList } from "./PlannerSectionList";
import { PLANNER_SECTIONS, resolvePlannerSection } from "./plannerSections";

const SECTION_NAMES = [
  "Iniciativas",
  "Pipeline",
  "Roadmap",
  "Brain",
  "Agentes",
  "Canvas",
  "Conversa com agentes",
];
const SECTION_LINES = [
  "Agrupe o trabalho em iniciativas e acompanhe o andamento de cada uma.",
  "Veja cada trabalho avançar da ideia até a entrega.",
  "Planeje o que vem a seguir, em ordem e no tempo.",
  "Guarde o conhecimento e as decisões do projeto em um só lugar.",
  "Configure os agentes que trabalham nos seus projetos.",
  "Esboce ideias e planos em um quadro livre.",
  "Converse com seus agentes sobre o trabalho, fora de uma thread.",
];

const modeOption = (name: "Builder" | "Planner") => page.getByRole("button", { name, exact: true });

function ControlledSwitch({ onModeChange }: { onModeChange: (mode: SidebarMode) => void }) {
  const [mode, setMode] = useState<SidebarMode>("builder");
  return (
    <SidebarModeSwitch
      mode={mode}
      onModeChange={(next) => {
        setMode(next);
        onModeChange(next);
      }}
    />
  );
}

describe("#103 mode switch and Planner placeholder components", () => {
  it("AC-1 and AC-10: the switch marks the given mode, is operable by keyboard and cannot be emptied", async () => {
    const onModeChange = vi.fn();
    await using screen = await render(<ControlledSwitch onModeChange={onModeChange} />, {
      locale: "pt-BR",
    });

    await expect
      .element(screen.getByRole("group", { name: "Modo da barra lateral" }))
      .toBeVisible();
    await expect.element(modeOption("Builder")).toHaveAttribute("aria-pressed", "true");
    await expect.element(modeOption("Planner")).toHaveAttribute("aria-pressed", "false");

    await userEvent.tab();
    await expect.element(modeOption("Builder")).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(modeOption("Planner")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(modeOption("Planner")).toHaveAttribute("aria-pressed", "true");
    expect(onModeChange).toHaveBeenLastCalledWith("planner");

    await userEvent.keyboard("{ArrowLeft}");
    await userEvent.keyboard(" ");
    await expect.element(modeOption("Builder")).toHaveAttribute("aria-pressed", "true");
    expect(onModeChange).toHaveBeenLastCalledWith("builder");

    onModeChange.mockClear();
    await userEvent.keyboard("{Enter}");
    await expect.element(modeOption("Builder")).toHaveAttribute("aria-pressed", "true");
    expect(onModeChange).not.toHaveBeenCalled();
  });

  it("AC-2: the section list holds the seven sections in order and marks the open one", async () => {
    expect(PLANNER_SECTIONS.map((section) => section.id)).toEqual([
      "initiatives",
      "pipeline",
      "roadmap",
      "brain",
      "agents",
      "canvas",
      "agent-chat",
    ]);
    await using screen = await render(
      <SidebarProvider>
        <PlannerSectionList activeSection="roadmap" />
      </SidebarProvider>,
      { locale: "pt-BR", router: "/planner/roadmap" },
    );

    const links = screen.container.querySelectorAll("a");
    expect([...links].map((link) => link.textContent?.trim())).toEqual(SECTION_NAMES);
    expect(
      [...links].map((link) => link.getAttribute("href")),
      "each section links to its route",
    ).toEqual(PLANNER_SECTIONS.map((section) => `/planner/${section.id}`));
    await expect
      .element(screen.getByRole("link", { name: "Roadmap", exact: true }))
      .toHaveAttribute("aria-current", "page");
    expect(screen.container.querySelectorAll("[aria-current]")).toHaveLength(1);
  });

  it("AC-4: every section's placeholder shows its pt-BR name, Em breve and one line, in the empty-state style", async () => {
    expect(PLANNER_SECTIONS).toHaveLength(SECTION_NAMES.length);
    for (const [index, section] of PLANNER_SECTIONS.entries()) {
      await using screen = await render(
        <SidebarProvider>
          <PlannerPlaceholderPage section={section} />
        </SidebarProvider>,
        { locale: "pt-BR" },
      );
      const name = SECTION_NAMES[index]!;
      await expect.element(screen.getByText(name, { exact: true }).first()).toBeVisible();
      await expect.element(screen.getByText("Em breve", { exact: true })).toBeVisible();
      expect(screen.container.querySelector('[data-slot="empty"]')).not.toBeNull();
      expect(
        screen.container.querySelector('[data-slot="empty-description"]')?.textContent?.trim(),
        `${section.id}: one line on what it will do`,
      ).toBe(SECTION_LINES[index]);
      expect(screen.container.querySelector('[role="alert"]')).toBeNull();
    }
  });

  it("AC-4: an unknown section id resolves to the Initiatives placeholder", () => {
    expect(resolvePlannerSection("unknown").id).toBe("initiatives");
    expect(resolvePlannerSection("brain").id).toBe("brain");
  });
});
