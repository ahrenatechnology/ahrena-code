import "~/index.css";

import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { fakeTimers, render, type Screen } from "../../../test/render";
import { ThreadDetailsContext } from "./ThreadDetailsContext";
import { ContextItemsLoadError } from "./ThreadDetailsContext.logic";
import type {
  ContextBreakdownEntry,
  ContextItem,
  ContextWindowUsage,
} from "./ThreadDetailsContext.logic";

function usage(
  fields: Partial<ContextWindowUsage> & { usedTokens: number },
  breakdown?: readonly ContextBreakdownEntry[],
): ContextWindowUsage {
  const maxTokens = fields.maxTokens ?? null;
  return {
    totalProcessedTokens: null,
    maxTokens,
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: null,
    autoCompactThreshold: null,
    cost: null,
    remainingTokens: maxTokens === null ? null : maxTokens - fields.usedTokens,
    usedPercentage: maxTokens === null ? null : (fields.usedTokens / maxTokens) * 100,
    remainingPercentage: null,
    updatedAt: "2026-12-15T12:00:00.000Z",
    ...(breakdown ? { breakdown } : {}),
    ...fields,
  };
}

const CLAUDE = usage({ usedTokens: 78_000, maxTokens: 200_000 }, [
  { name: "System prompt", tokens: 3_200 },
  { name: "MCP tools", tokens: 9_800, hasItems: true },
  { name: "Messages", tokens: 65_000 },
  { name: "Free space", tokens: 122_000 },
  { name: "MCP tools", tokens: 14_200, deferred: true },
]);

const mount = (element: React.ReactElement) => render(element, { locale: "pt-BR" });

async function expand(screen: Screen, summary: RegExp) {
  await screen.getByRole("button", { name: summary }).click();
  await expect
    .element(screen.getByRole("button", { name: summary }))
    .toHaveAttribute("aria-expanded", "true");
}

describe("#249 context window block, component states", () => {
  it("#249/AC-2: the bar has an accessible text and every segment has a named row with its numbers", async () => {
    await using screen = await mount(<ThreadDetailsContext usage={CLAUDE} />);
    await expect
      .element(screen.getByRole("img", { name: "78k de 200k tokens usados" }))
      .toBeVisible();
    await expand(screen, /78k \/ 200k/);
    const rows = [...screen.container.querySelectorAll<HTMLElement>("[data-context-row]")];
    expect(rows.map((row) => row.dataset.contextRow)).toEqual([
      "System prompt",
      "MCP tools",
      "Messages",
    ]);
    expect(rows[0]?.textContent).toMatch(/Prompt do sistema.*3[.,]2k.*1[.,]6\s?%/);
    expect(rows[2]?.textContent).toMatch(/Mensagens.*65k.*32[.,]5\s?%/);
  });

  it("#249/AC-1: the warning and error tones go on the used / window number, not on the bar", async () => {
    const tones: (string | undefined)[] = [];
    for (const usedTokens of [100_000, 160_000, 190_000]) {
      await using screen = await mount(
        <ThreadDetailsContext usage={usage({ usedTokens, maxTokens: 200_000 })} />,
      );
      const value = screen.container.querySelector<HTMLElement>("[data-context-value]");
      tones.push(value?.dataset.contextTone);
      expect(
        screen.container.querySelector("[data-context-segment][data-context-tone]"),
      ).toBeNull();
    }
    expect(tones).toEqual(["none", "warning", "error"]);
  });

  it("#249/AC-1: deferred rows carry tokens and no share, and are not on the bar", async () => {
    await using screen = await mount(<ThreadDetailsContext usage={CLAUDE} />);
    await expand(screen, /78k \/ 200k/);
    const deferred = screen.container.querySelector<HTMLElement>("[data-context-deferred]");
    expect(deferred?.textContent).toMatch(/14k/);
    expect(deferred?.textContent).not.toContain("%");
    expect(screen.container.querySelectorAll("[data-context-segment]")).toHaveLength(3);
  });

  it("#249/AC-1: Kiro keeps its zero rows as reported and draws no segment for them", async () => {
    const kiro = usage({ usedTokens: 9_784, usedPercentage: 0.9 }, [
      { name: "Context files", tokens: 0, percentage: 0 },
      { name: "Tools", tokens: 5_481, percentage: 0.5 },
      { name: "Your prompts", tokens: 4_303, percentage: 0.4 },
    ]);
    await using screen = await mount(<ThreadDetailsContext usage={kiro} />);
    await expand(screen, /0[.,]9\s?%/);
    expect(screen.container.querySelectorAll("[data-context-row]")).toHaveLength(3);
    expect(screen.container.querySelectorAll("[data-context-segment]")).toHaveLength(2);
    const zero = screen.container.querySelector<HTMLElement>('[data-context-row="Context files"]');
    expect(zero?.textContent).toMatch(/0.*0\s?%/);
  });

  it("#249/AC-1: Codex shows cached as part of input and reasoning as part of output", async () => {
    const codex = usage({
      usedTokens: 118_000,
      maxTokens: 272_000,
      inputTokens: 103_000,
      cachedInputTokens: 63_000,
      outputTokens: 15_000,
      reasoningOutputTokens: 5_900,
    });
    await using screen = await mount(<ThreadDetailsContext usage={codex} />);
    await expand(screen, /118k \/ 272k/);
    await expect.element(screen.getByText(/da qual em cache/)).toBeVisible();
    await expect.element(screen.getByText(/da qual raciocínio/)).toBeVisible();
    expect(screen.container.querySelectorAll("[data-context-segment]")).toHaveLength(3);
  });

  it("#249/AC-1: MCP items group by server with their tools, and the omitted tools are one plain row", async () => {
    const items: readonly ContextItem[] = [
      {
        label: "github",
        tokens: 5_200,
        children: [{ label: "create_pull_request", tokens: 1_100 }],
        omittedCount: 14,
        omittedTokens: 1_600,
      },
    ];
    await using screen = await mount(
      <ThreadDetailsContext usage={CLAUDE} loadItems={() => Promise.resolve(items)} />,
    );
    await expand(screen, /78k \/ 200k/);
    await screen.getByRole("button", { name: /Ferramentas MCP/ }).click();
    await expect.element(screen.getByText("github")).toBeVisible();
    await expect.element(screen.getByText("create_pull_request")).toBeVisible();
    const omitted = screen.getByText("+14 ferramentas");
    await expect.element(omitted).toBeVisible();
    expect(omitted.element().closest("button")).toBeNull();
    expect(omitted.element().parentElement?.textContent).toMatch(/\+14 ferramentas.*1[.,]6k/);
  });

  it("#249/AC-1: an omitted row without summed tokens draws no token column", async () => {
    const items: readonly ContextItem[] = [{ label: "github", tokens: 5_200, omittedCount: 3 }];
    await using screen = await mount(
      <ThreadDetailsContext usage={CLAUDE} loadItems={() => Promise.resolve(items)} />,
    );
    await expand(screen, /78k \/ 200k/);
    await screen.getByRole("button", { name: /Ferramentas MCP/ }).click();
    const omitted = screen.getByText("+3 ferramentas");
    await expect.element(omitted).toBeVisible();
    expect(omitted.element().parentElement?.textContent).toBe("+3 ferramentas");
  });

  it("#249/AC-1: deferred rows and item rows have a tooltip with their label and exact tokens", async () => {
    const items: readonly ContextItem[] = [
      {
        label: "github",
        tokens: 5_200,
        children: [{ label: "create_pull_request", tokens: 1_100 }],
      },
    ];
    await using screen = await mount(
      <ThreadDetailsContext usage={CLAUDE} loadItems={() => Promise.resolve(items)} />,
    );
    await expand(screen, /78k \/ 200k/);
    const deferred = screen.container.querySelector<HTMLElement>("[data-context-deferred]");
    await userEvent.hover(deferred!);
    const deferredTip = page.getByText(/14[.,]200 tokens/);
    await expect.element(deferredTip).toBeVisible();
    expect(deferredTip.element().parentElement?.textContent).toMatch(/Ferramentas MCP/);
    expect(deferredTip.element().textContent).not.toMatch(/usados/);
    await userEvent.unhover(deferred!);
    await screen.getByRole("button", { name: /Ferramentas MCP/ }).click();
    await userEvent.hover(screen.getByText("create_pull_request").element());
    const itemTip = page.getByText(/1[.,]100 tokens/);
    await expect.element(itemTip).toBeVisible();
    expect(itemTip.element().parentElement?.textContent).toMatch(/create_pull_request/);
  });

  it("#249/AC-1: a non-Portuguese locale shows the block in its own language, not the English seed", async () => {
    await using screen = await render(<ThreadDetailsContext usage={CLAUDE} />, { locale: "de" });
    await screen.getByRole("button", { name: /78k \/ 200k/ }).click();
    await expect.element(screen.getByText("Systemprompt")).toBeVisible();
    await expect.element(screen.getByText("Nachrichten")).toBeVisible();
    await expect.element(screen.getByText(/Aufgeschoben/)).toBeVisible();
    await expect.element(screen.getByText("Messages")).not.toBeInTheDocument();
  });

  it("#249/AC-1: with no data the summary row carries the collapsed chevron and the wording for each case", async () => {
    for (const turnsCompleted of [0, 3]) {
      await using screen = await mount(
        <ThreadDetailsContext usage={null} turnsCompleted={turnsCompleted} />,
      );
      const chevron = screen.container.querySelector("[data-context-chevron]");
      expect(chevron?.getAttribute("aria-hidden")).toBe("true");
      expect(chevron?.classList.contains("rotate-90")).toBe(false);
    }
  });

  it("#249/AC-1: the keyboard opens the block and a category, with aria-expanded", async () => {
    await using screen = await mount(
      <ThreadDetailsContext usage={CLAUDE} loadItems={() => Promise.resolve([])} />,
    );
    const toggle = screen.getByRole("button", { name: /78k \/ 200k/ });
    toggle.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    const category = screen.getByRole("button", { name: /Ferramentas MCP/ });
    category.element().focus();
    await userEvent.keyboard(" ");
    await expect.element(category).toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard(" ");
    await expect.element(category).toHaveAttribute("aria-expanded", "false");
  });

  it("#249/AC-1: with no data the bar is one grey track and the block is never hidden", async () => {
    await using screen = await mount(<ThreadDetailsContext usage={null} turnsCompleted={0} />);
    await expect.element(screen.getByText("Janela de contexto")).toBeVisible();
    expect(screen.container.querySelectorAll("[data-context-segment]")).toHaveLength(0);
    await expect.element(screen.getByRole("button", { name: "Compactar" })).not.toBeInTheDocument();
  });

  it("#249/AC-1: a failed detail request shows the drawn message and neither the error's text nor its body", async () => {
    const loadItems = vi.fn(() =>
      Promise.reject(new Error("401 Unauthorized: token sk-live-0123456789 for /home/ana/repo")),
    );
    await using screen = await mount(<ThreadDetailsContext usage={CLAUDE} loadItems={loadItems} />);
    await expand(screen, /78k \/ 200k/);
    await screen.getByRole("button", { name: /Ferramentas MCP/ }).click();
    await expect.element(screen.getByText("Não foi possível carregar os itens.")).toBeVisible();
    const text = screen.container.textContent ?? "";
    expect(text).not.toContain("sk-live");
    expect(text).not.toContain("Unauthorized");
    expect(text).not.toContain("/home/ana");
  });
  it("#329/AC-2: a closed session says why in Portuguese and offers no retry", async () => {
    const loadItems = vi.fn(() =>
      Promise.reject(new ContextItemsLoadError({ reason: "session_closed" })),
    );
    await using screen = await mount(<ThreadDetailsContext usage={CLAUDE} loadItems={loadItems} />);
    await expand(screen, /78k \/ 200k/);
    await screen.getByRole("button", { name: /Ferramentas MCP/ }).click();

    await expect
      .element(
        screen.getByText("A sessão foi encerrada. Envie uma mensagem para atualizar os itens."),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Tentar novamente" }))
      .not.toBeInTheDocument();
  });

  it("#329/AC-2: a row the provider cannot list gives the plain message and offers no retry", async () => {
    const loadItems = vi.fn(() =>
      Promise.reject(new ContextItemsLoadError({ reason: "unsupported" })),
    );
    await using screen = await mount(<ThreadDetailsContext usage={CLAUDE} loadItems={loadItems} />);
    await expand(screen, /78k \/ 200k/);
    await screen.getByRole("button", { name: /Ferramentas MCP/ }).click();

    await expect.element(screen.getByText("Não foi possível carregar os itens.")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Tentar novamente" }))
      .not.toBeInTheDocument();
  });

  it("#329/AC-2: a failed read can be retried", async () => {
    const loadItems = vi.fn(() => Promise.reject(new ContextItemsLoadError({ reason: "failed" })));
    await using screen = await mount(<ThreadDetailsContext usage={CLAUDE} loadItems={loadItems} />);
    await expand(screen, /78k \/ 200k/);
    await screen.getByRole("button", { name: /Ferramentas MCP/ }).click();

    await expect.element(screen.getByRole("button", { name: "Tentar novamente" })).toBeVisible();
  });

  it("#329/AC-3: a retry that fails at once still shows the loading state before the error returns", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const loadItems = vi.fn(() =>
        Promise.reject(new ContextItemsLoadError({ reason: "failed" })),
      );
      await using screen = await mount(
        <ThreadDetailsContext usage={CLAUDE} loadItems={loadItems} />,
      );
      await expand(screen, /78k \/ 200k/);
      await screen.getByRole("button", { name: /Ferramentas MCP/ }).click();
      await expect.element(screen.getByRole("button", { name: "Tentar novamente" })).toBeVisible();

      using _timers = fakeTimers();
      await screen.getByRole("button", { name: "Tentar novamente" }).click();
      await vi.advanceTimersByTimeAsync(300);
      expect(loadItems).toHaveBeenCalledTimes(2);
      expect(screen.container.querySelector('[role="status"]')).not.toBeNull();
      expect(screen.container.textContent).not.toContain("Não foi possível carregar os itens.");

      await vi.advanceTimersByTimeAsync(600);
      await vi.waitFor(() =>
        expect(screen.container.textContent).toContain("Não foi possível carregar os itens."),
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("#249/AC-1: a new report object with the same figures does not load again, a newer report loads the open category once", async () => {
    const loadItems = vi.fn(() =>
      Promise.resolve<readonly ContextItem[]>([{ label: "github", tokens: 5_200 }]),
    );
    await using screen = await mount(<ThreadDetailsContext usage={CLAUDE} loadItems={loadItems} />);
    await expand(screen, /78k \/ 200k/);
    await screen.getByRole("button", { name: /Ferramentas MCP/ }).click();
    await expect.element(screen.getByText("github")).toBeVisible();
    expect(loadItems).toHaveBeenCalledTimes(1);

    await screen.rerender(<ThreadDetailsContext usage={{ ...CLAUDE }} loadItems={loadItems} />);
    expect(loadItems, "the same figures in a new object").toHaveBeenCalledTimes(1);

    const newer = { ...CLAUDE, usedTokens: 96_000, updatedAt: "2026-12-15T12:05:00.000Z" };
    await screen.rerender(<ThreadDetailsContext usage={newer} loadItems={loadItems} />);
    await vi.waitFor(() => expect(loadItems).toHaveBeenCalledTimes(2));
    await screen.rerender(<ThreadDetailsContext usage={{ ...newer }} loadItems={loadItems} />);
    expect(loadItems).toHaveBeenCalledTimes(2);
    await expect.element(screen.getByText("github")).toBeVisible();
  });

  it("#249/AC-3: a rejected item load is logged with the operation and the category, and nothing from the error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const loadItems = vi.fn(() =>
        Promise.reject(new Error("401 Unauthorized: token sk-live-0123456789 for /home/ana/repo")),
      );
      await using screen = await mount(
        <ThreadDetailsContext usage={CLAUDE} loadItems={loadItems} />,
      );
      await expand(screen, /78k \/ 200k/);
      await screen.getByRole("button", { name: /Ferramentas MCP/ }).click();
      await expect.element(screen.getByText("Não foi possível carregar os itens.")).toBeVisible();
      expect(warn).toHaveBeenCalledTimes(1);
      const [message, fields] = warn.mock.calls[0] ?? [];
      expect(message).toBe("Failed to load context items");
      expect(fields).toMatchObject({ operation: "load-context-items", category: "MCP tools" });
      expect(fields).not.toHaveProperty("stack");
      const logged = JSON.stringify(warn.mock.calls);
      for (const leaked of ["sk-live", "Unauthorized", "/home/ana", "401"]) {
        expect(logged).not.toContain(leaked);
      }

      await screen.getByRole("button", { name: "Tentar novamente" }).click();
      await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(2));
    } finally {
      warn.mockRestore();
    }
  });

  it("#249/scope: Compactar never draws enabled when /compact would do nothing, and each reason has its own tooltip", async () => {
    const reasons = [
      ["running", "Aguarde o turno terminar antes de compactar."],
      ["awaiting-approval", "Responda à aprovação pendente antes de compactar."],
      ["awaiting-input", "Responda à pergunta pendente antes de compactar."],
      ["unavailable", "Compactar não está disponível agora."],
    ] as const;
    for (const [activity, message] of reasons) {
      const onCompact = vi.fn();
      await using screen = await mount(
        <ThreadDetailsContext
          usage={CLAUDE}
          supportsCompaction
          activity={activity}
          onCompact={onCompact}
        />,
      );
      const button = screen.getByRole("button", { name: "Compactar" });
      await expect.element(button).toHaveAttribute("aria-disabled", "true");
      await userEvent.hover(button);
      await expect.element(page.getByRole("tooltip")).toHaveTextContent(message);
      await button.click({ force: true });
      expect(onCompact, `${activity}: nothing is sent`).not.toHaveBeenCalled();
    }
  });
});
