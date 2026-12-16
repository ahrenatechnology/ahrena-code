import "~/index.css";

import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { useEffect, useState, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render, type Screen } from "../../../test/render";
import { resolveThreadDetailsVisibility } from "./threadDetailsItems";
import { ThreadDetailsContext } from "./ThreadDetailsUsage";

// Red skeleton: mounts the real block against docs/wireframes/thread-details-context-window.md.
// The later layers add the snapshot `breakdown`, the block props used in blockProps, and the
// markup seams `data-context-segment` (with `data-tokens`), `data-context-row`, `data-context-dot`
// and `data-tone` on the used / window number. The contract layer may rename them and update here.

type Activity = "idle" | "running" | "awaiting-approval";

interface BreakdownEntry {
  readonly name: string;
  readonly tokens: number;
  readonly deferred?: boolean;
  /** The category can be expanded to its items. */
  readonly hasItems?: boolean;
}

interface Item {
  readonly label: string;
  readonly tokens: number;
}

type Usage = ContextWindowSnapshot & { readonly breakdown?: readonly BreakdownEntry[] };

interface BlockInput {
  readonly usage: Usage | null;
  readonly supportsCompaction?: boolean;
  readonly activity?: Activity;
  readonly turnsCompleted?: number;
  readonly onCompact?: () => void;
  readonly loadItems?: (category: string) => Promise<readonly Item[]>;
  readonly compacting?: boolean;
}

const UPDATED_AT = "2026-12-15T12:00:00.000Z";

function snapshot(fields: Partial<ContextWindowSnapshot> & { usedTokens: number }): Usage {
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
    remainingPercentage: maxTokens === null ? null : 100 - (fields.usedTokens / maxTokens) * 100,
    updatedAt: UPDATED_AT,
    ...fields,
  };
}

// Claude `getContextUsage`: 78k used of 200k. The SDK also reports its own free space (which
// leaves out the autocompact buffer) and the buffer itself; the block shows neither as reported.
const CLAUDE_USED: readonly BreakdownEntry[] = [
  { name: "System prompt", tokens: 3_200 },
  { name: "System tools", tokens: 11_400 },
  { name: "MCP tools", tokens: 9_800, hasItems: true },
  { name: "MCP instructions", tokens: 1_100 },
  { name: "Custom agents", tokens: 1_600, hasItems: true },
  { name: "Memory files", tokens: 4_700, hasItems: true },
  { name: "Skills", tokens: 2_300, hasItems: true },
  { name: "Messages", tokens: 43_900 },
];
const CLAUDE: Usage = {
  ...snapshot({ usedTokens: 78_000, maxTokens: 200_000, autoCompactThreshold: 160_000 }),
  breakdown: [
    ...CLAUDE_USED,
    { name: "Free space", tokens: 82_000 },
    { name: "Autocompact buffer", tokens: 40_000 },
    { name: "MCP tools", tokens: 14_200, deferred: true },
    { name: "System tools", tokens: 2_100, deferred: true },
  ],
};
const CLAUDE_LABELS_IN_ORDER = [
  "Prompt do sistema",
  "Ferramentas do sistema",
  "Ferramentas MCP",
  "Instruções MCP",
  "Agentes personalizados",
  "Arquivos de memória",
  "Skills",
  "Mensagens",
] as const;

const MEMORY_FILES: readonly Item[] = [
  { label: "CLAUDE.md", tokens: 2_400 },
  { label: "~/.claude/CLAUDE.md", tokens: 1_400 },
  { label: ".claude/rules/web.md", tokens: 931 },
];

// Kiro `_meta.kiro.breakdown`: no window size, no threshold, only what Kiro reports.
const KIRO: Usage = {
  ...snapshot({ usedTokens: 9_784 }),
  usedPercentage: 0.9,
  breakdown: [
    { name: "Context files", tokens: 0 },
    { name: "Tools", tokens: 5_481 },
    { name: "Memory", tokens: 0 },
    { name: "Kiro responses", tokens: 0 },
    { name: "Your prompts", tokens: 4_303 },
    { name: "Session files", tokens: 0 },
  ],
};

// Codex: totals and the input / cached / output split only.
const CODEX: Usage = snapshot({
  usedTokens: 118_000,
  maxTokens: 272_000,
  inputTokens: 103_000,
  cachedInputTokens: 63_000,
  outputTokens: 15_000,
});

function blockProps(input: BlockInput): ComponentProps<typeof ThreadDetailsContext> {
  // The block takes a non-null snapshot and none of the seams above today; the wireframe makes it
  // render without a snapshot and take them. The contract layer replaces this cast with the types.
  return {
    supportsCompaction: true,
    activity: "idle",
    turnsCompleted: 1,
    onCompact: () => {},
    loadItems: () => Promise.resolve([]),
    compacting: false,
    ...input,
  } as unknown as ComponentProps<typeof ThreadDetailsContext>;
}

async function mount(input: BlockInput) {
  return render(<ThreadDetailsContext {...blockProps(input)} />, {
    router: false,
    locale: "pt-BR",
  });
}

// The compaction the block triggers is controlled from outside, as in the card: the click sends
// `/compact`, the provider reports it running, then done with lower totals.
function CompactionHarness({
  input,
  onFinishReady,
}: {
  readonly input: BlockInput;
  readonly onFinishReady: (finish: (usage: Usage) => Promise<void>) => void;
}) {
  const [compacting, setCompacting] = useState(false);
  const [usage, setUsage] = useState(input.usage);
  useEffect(() => {
    onFinishReady((next) =>
      act(() => {
        setUsage(next);
        setCompacting(false);
      }),
    );
  }, [onFinishReady]);
  return (
    <ThreadDetailsContext
      {...blockProps({
        ...input,
        usage,
        compacting,
        onCompact: () => {
          input.onCompact?.();
          setCompacting(true);
        },
      })}
    />
  );
}

const disclosure = (screen: Screen) => screen.getByRole("button", { expanded: false }).first();
const compactar = (screen: Screen) => screen.getByRole("button", { name: "Compactar" });

async function expand(screen: Screen) {
  await disclosure(screen).click();
  await expect.element(screen.getByText("Livre")).toBeVisible();
}

function textOrder(screen: Screen, labels: readonly string[]) {
  const text = screen.container.textContent ?? "";
  return labels.map((label) => text.indexOf(label));
}

function segments(screen: Screen) {
  const found = [...screen.container.querySelectorAll<HTMLElement>("[data-context-segment]")];
  if (found.length === 0) throw new Error("The bar has no [data-context-segment] segments");
  return found;
}

async function expectDisabled(locator: ReturnType<typeof compactar>) {
  await vi.waitFor(() => {
    const button = locator.element() as HTMLButtonElement;
    expect(button.disabled || button.getAttribute("aria-disabled") === "true").toBe(true);
  });
}

describe("#249 Thread Details context window block", () => {
  it("#249/AC-1: a new install shows the Context window block, and a stored choice to hide it is kept", () => {
    const newInstall = resolveThreadDetailsVisibility({
      threadDetailsItems: DEFAULT_CLIENT_SETTINGS.threadDetailsItems,
      threadDetailsUsageEnabled: DEFAULT_CLIENT_SETTINGS.threadDetailsUsageEnabled,
    });
    expect(newInstall.context, "the block is on by default").toBe(true);
    const hidden = resolveThreadDetailsVisibility({
      threadDetailsItems: { context: false },
      threadDetailsUsageEnabled: DEFAULT_CLIENT_SETTINGS.threadDetailsUsageEnabled,
    });
    expect(hidden.context, "a stored choice to hide it is kept").toBe(false);
  });

  it("#249/AC-1: the block opens collapsed, with the summary row only", async () => {
    await using screen = await mount({ usage: CLAUDE });
    await expect.element(screen.getByText("Janela de contexto")).toBeVisible();
    await expect.element(screen.getByText("78k / 200k")).toBeVisible();
    await expect.element(compactar(screen)).toBeVisible();
    await expect.element(screen.getByText("compacta em 160k (80%)")).toBeVisible();
    await expect.element(disclosure(screen)).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByText("Prompt do sistema")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Livre")).not.toBeInTheDocument();
  });

  it("#249/AC-2: a Claude thread lists the categories in /context order, each dot matching its bar segment, used rows summing to the total", async () => {
    await using screen = await mount({ usage: CLAUDE });
    await expand(screen);

    const positions = textOrder(screen, CLAUDE_LABELS_IN_ORDER);
    expect(
      positions.every((position) => position >= 0),
      "every category is listed",
    ).toBe(true);
    expect(positions, "categories keep the /context order").toEqual(
      positions.toSorted((a, b) => a - b),
    );
    await expect.element(screen.getByText("Autocompact buffer")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Buffer de autocompactação")).not.toBeInTheDocument();

    const usedTokens = segments(screen).reduce(
      (sum, segment) => sum + Number(segment.dataset.tokens),
      0,
    );
    expect(usedTokens, "the used segments sum to the used total").toBe(78_000);

    const rows = [...screen.container.querySelectorAll<HTMLElement>("[data-context-row]")];
    expect(rows.length, "one row per used category").toBeGreaterThanOrEqual(CLAUDE_USED.length);
    for (const segment of segments(screen)) {
      const row = rows.find(
        (candidate) => candidate.dataset.contextRow === segment.dataset.contextSegment,
      );
      const dot = row?.querySelector<HTMLElement>("[data-context-dot]");
      expect(dot, `the row of ${segment.dataset.contextSegment} has a dot`).toBeTruthy();
      expect(getComputedStyle(dot!).backgroundColor, "the dot has the segment's colour").toBe(
        getComputedStyle(segment).backgroundColor,
      );
    }

    // Free space is one plain row: the window minus used, not the SDK's own figure.
    await expect.element(screen.getByText("Livre")).toBeVisible();
    await expect.element(screen.getByText(/^122/).first()).toBeVisible();
    await expect.element(screen.getByText("Adiados", { exact: false })).toBeVisible();
    await expect.element(screen.getByText("compacta em 160k (80%)")).toBeVisible();
  });

  it("#249/AC-3: expanding a category loads its items, shows an error with a retry, and retry loads again", async () => {
    const loadItems = vi
      .fn<(category: string) => Promise<readonly Item[]>>()
      .mockRejectedValueOnce(new Error("detail unavailable"))
      .mockResolvedValue(MEMORY_FILES);
    await using screen = await mount({ usage: CLAUDE, loadItems });
    await expand(screen);
    expect(
      loadItems,
      "the detail is not loaded until a category is expanded",
    ).not.toHaveBeenCalled();

    await screen.getByRole("button", { name: /Arquivos de memória/ }).click();
    await expect.element(screen.getByText("Não foi possível carregar os itens.")).toBeVisible();
    expect(loadItems).toHaveBeenCalledTimes(1);
    await expect.element(screen.getByText("78k / 200k")).toBeVisible();

    await screen.getByRole("button", { name: "Tentar novamente" }).click();
    await expect.element(screen.getByText("CLAUDE.md", { exact: true })).toBeVisible();
    await expect.element(screen.getByText(".claude/rules/web.md")).toBeVisible();
    await expect
      .element(screen.getByText("Não foi possível carregar os itens."))
      .not.toBeInTheDocument();
    expect(loadItems).toHaveBeenCalledTimes(2);
  });

  it("#249/AC-3: while the detail loads, the category stays open with a loading state and the totals do not change", async () => {
    const pending = Promise.withResolvers<readonly Item[]>();
    const loadItems = vi.fn(() => pending.promise);
    await using screen = await mount({ usage: CLAUDE, loadItems });
    await expand(screen);

    await screen.getByRole("button", { name: /Arquivos de memória/ }).click();
    await expect.element(screen.getByRole("status", { name: /carregando/i })).toBeVisible();
    await expect.element(screen.getByText("78k / 200k")).toBeVisible();

    await act(() => pending.resolve(MEMORY_FILES));
    await expect.element(screen.getByText("~/.claude/CLAUDE.md")).toBeVisible();
  });

  it("#249/AC-4: a Codex thread shows the input, cached and output split with the note, no category list and no mark", async () => {
    await using screen = await mount({ usage: CODEX });
    await expect.element(screen.getByText("118k / 272k")).toBeVisible();
    await disclosure(screen).click();
    await expect.element(screen.getByText("Entrada")).toBeVisible();
    await expect.element(screen.getByText(/em cache/)).toBeVisible();
    await expect.element(screen.getByText("Saída")).toBeVisible();
    await expect
      .element(screen.getByText("Este provedor não detalha categorias de contexto."))
      .toBeVisible();
    await expect.element(screen.getByText("Prompt do sistema")).not.toBeInTheDocument();
    await expect.element(screen.getByText(/compacta em/)).not.toBeInTheDocument();
  });

  it("#249/AC-5: a Kiro thread lists only the categories Kiro reports, with tokens and %", async () => {
    await using screen = await mount({ usage: KIRO });
    await disclosure(screen).click();
    for (const label of [
      "Arquivos de contexto",
      "Ferramentas",
      "Memória",
      "Respostas do Kiro",
      "Seus prompts",
      "Arquivos da sessão",
    ]) {
      await expect.element(screen.getByText(label, { exact: true })).toBeVisible();
    }
    await expect.element(screen.getByText(/5[.,]5k/).first()).toBeVisible();
    await expect.element(screen.getByText(/0[.,]5\s?%/).first()).toBeVisible();
    await expect.element(screen.getByText("Livre")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Prompt do sistema")).not.toBeInTheDocument();
    await expect.element(screen.getByText(/compacta em/)).not.toBeInTheDocument();
  });

  it("#249/AC-6: a provider that has not reported usage still shows the block, with the wording for before and after the first turn", async () => {
    {
      await using fresh = await mount({ usage: null, turnsCompleted: 0 });
      await expect.element(fresh.getByText("Janela de contexto")).toBeVisible();
      await expect.element(fresh.getByText("Aguardando o primeiro turno…")).toBeVisible();
    }
    await using silent = await mount({ usage: null, turnsCompleted: 3 });
    await expect.element(silent.getByText("Janela de contexto")).toBeVisible();
    await expect
      .element(silent.getByText("Este provedor não informou o uso de contexto nesta conversa."))
      .toBeVisible();
  });

  it("#249/AC-8: after a turn the numbers refresh in place and open categories stay open and reload once, with no detail call per render", async () => {
    const loadItems = vi.fn(() => Promise.resolve(MEMORY_FILES));
    await using screen = await mount({ usage: CLAUDE, loadItems });
    await expand(screen);
    await screen.getByRole("button", { name: /Arquivos de memória/ }).click();
    await expect.element(screen.getByText("CLAUDE.md", { exact: true })).toBeVisible();
    expect(loadItems).toHaveBeenCalledTimes(1);

    await screen.rerender(<ThreadDetailsContext {...blockProps({ usage: CLAUDE, loadItems })} />);
    expect(loadItems, "a render without a new report does not load again").toHaveBeenCalledTimes(1);

    const afterTurn = {
      ...CLAUDE,
      ...snapshot({ usedTokens: 96_000, maxTokens: 200_000, autoCompactThreshold: 160_000 }),
    };
    await screen.rerender(
      <ThreadDetailsContext {...blockProps({ usage: afterTurn, loadItems })} />,
    );
    await expect.element(screen.getByText("96k / 200k")).toBeVisible();
    await expect.element(screen.getByText("CLAUDE.md", { exact: true })).toBeVisible();
    await vi.waitFor(() => expect(loadItems).toHaveBeenCalledTimes(2));
  });

  it("#249/AC-9: the labels are pt-BR on screen", async () => {
    await using screen = await mount({ usage: CLAUDE });
    await expect.element(screen.getByText("Janela de contexto")).toBeVisible();
    await expect.element(screen.getByText("Context window")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Compactar")).toBeVisible();
  });

  it("#249/scope: Compactar sends the same /compact, shows Compactando… disabled until it ends, then refreshes in place", async () => {
    const onCompact = vi.fn();
    const compaction: { finish: ((usage: Usage) => Promise<void>) | null } = { finish: null };
    await using screen = await render(
      <CompactionHarness
        input={{ usage: CLAUDE, onCompact }}
        onFinishReady={(next) => (compaction.finish = next)}
      />,
      { router: false, locale: "pt-BR" },
    );
    await compactar(screen).click();
    expect(onCompact, "one /compact is sent").toHaveBeenCalledTimes(1);
    const running = screen.getByRole("button", { name: "Compactando…" });
    await expect.element(running).toBeVisible();
    await expectDisabled(running);
    await expect.element(screen.getByText("78k / 200k")).toBeVisible();

    await compaction.finish?.({
      ...CLAUDE,
      ...snapshot({ usedTokens: 22_000, maxTokens: 200_000, autoCompactThreshold: 160_000 }),
    });
    await expect.element(screen.getByText("22k / 200k")).toBeVisible();
    await expect.element(compactar(screen)).toBeVisible();
  });

  it("#249/scope: Compactar is disabled with an explanatory tooltip while a turn runs or an approval is pending", async () => {
    for (const activity of ["running", "awaiting-approval"] as const) {
      await using screen = await mount({ usage: CLAUDE, activity });
      const button = compactar(screen);
      await expect.element(button).toBeVisible();
      await expectDisabled(button);
      await userEvent.hover(button);
      const tooltip = page.getByRole("tooltip");
      await expect.element(tooltip).toBeVisible();
      expect(
        (tooltip.element().textContent ?? "").trim().length,
        `${activity}: the tooltip says why`,
      ).toBeGreaterThan(0);
    }
  });

  it("#249/scope: Compactar is absent, not disabled, for a provider without /compact", async () => {
    await using screen = await mount({ usage: CLAUDE, supportsCompaction: false });
    await expect.element(screen.getByText("Janela de contexto")).toBeVisible();
    await expect.element(screen.getByText("78k / 200k")).toBeVisible();
    await expect.element(screen.getByText("Compactar")).not.toBeInTheDocument();
  });

  it("#249/scope: at 80% used the number takes the warning tone and at 90% the error tone", async () => {
    for (const [usedTokens, tone] of [
      [78_000, null],
      [160_000, "warning"],
      [180_000, "error"],
    ] as const) {
      await using screen = await mount({
        usage: {
          ...CLAUDE,
          ...snapshot({ usedTokens, maxTokens: 200_000, autoCompactThreshold: 160_000 }),
        },
      });
      const number = screen.getByText(`${usedTokens / 1_000}k / 200k`);
      await expect.element(number).toBeVisible();
      if (tone === null) await expect.element(number).not.toHaveAttribute("data-tone");
      else await expect.element(number).toHaveAttribute("data-tone", tone);
    }
  });
});
