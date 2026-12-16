import { describe, expect, it } from "vite-plus/test";

import {
  claudeContextBreakdown,
  claudeContextDetail,
  type ClaudeContextUsage,
} from "./claudeContextBreakdown.ts";

type Row = ClaudeContextUsage["categories"][number];

const row = (overrides: Partial<Row> & Pick<Row, "tokens" | "kind">): Row => ({
  name: "Row",
  color: "x",
  ...overrides,
});

const usage = (overrides: Partial<ClaudeContextUsage> = {}): ClaudeContextUsage => ({
  maxTokens: 200_000,
  isAutoCompactEnabled: true,
  memoryFiles: [],
  mcpTools: [],
  agents: [],
  categories: [],
  ...overrides,
});

const allRows: ClaudeContextUsage["categories"] = [
  row({ id: "system_prompt", kind: "used", tokens: 3_000, name: "Systemprompt" }),
  row({ id: "system_tools", kind: "used", tokens: 12_000 }),
  row({ id: "mcp_tools", kind: "used", tokens: 4_000 }),
  row({ id: "mcp_tools_deferred", kind: "deferred", tokens: 8_000, isDeferred: true }),
  row({ id: "custom_agents", kind: "used", tokens: 1_500 }),
  row({ id: "memory_files", kind: "used", tokens: 2_500 }),
  row({ id: "skills", kind: "used", tokens: 900 }),
  row({ id: "messages", kind: "used", tokens: 20_000 }),
  row({ id: "autocompact_buffer", kind: "buffer", tokens: 33_000 }),
  row({ id: "free_space", kind: "free", tokens: 100_000 }),
];

describe("claudeContextBreakdown", () => {
  it("#290/AC-1 maps the rows by stable id and kind, with used rows summing to the used total", () => {
    const { breakdown } = claudeContextBreakdown(
      usage({
        categories: allRows,
        memoryFiles: [{ path: "/a/CLAUDE.md", type: "Project", tokens: 2_500 }],
        agents: [{ agentType: "reviewer", source: "project", tokens: 1_500 }],
      }),
    );

    expect(breakdown?.coverage).toBe("full");
    expect(breakdown?.categories.map((category) => category.id)).toEqual(
      allRows.map((category) => category.id),
    );
    const used = breakdown?.categories
      .filter((category) => category.kind === "used")
      .reduce((sum, category) => sum + category.tokens, 0);
    expect(used).toBe(43_900);
    expect(breakdown?.categories.find((c) => c.id === "mcp_tools_deferred")?.kind).toBe("deferred");
    expect(breakdown?.categories.find((c) => c.id === "autocompact_buffer")?.kind).toBe("buffer");
    expect(breakdown?.categories.find((c) => c.id === "free_space")?.kind).toBe("free");
    expect(breakdown?.categories.find((c) => c.id === "system_prompt")?.percent).toBe(1.5);
  });

  it("#290/AC-1 reports partial coverage when a row without a known id is dropped", () => {
    const { breakdown } = claudeContextBreakdown(
      usage({
        categories: [
          row({ id: "system_prompt", kind: "used", tokens: 3_000 }),
          row({ id: "future_row" as never, kind: "used", tokens: 777 }),
        ],
      }),
    );
    expect(breakdown?.coverage).toBe("partial");
    expect(breakdown?.categories.map((category) => category.id)).toEqual(["system_prompt"]);
  });

  it("#290/AC-1 reports partial coverage when a row has no id at all", () => {
    const { breakdown } = claudeContextBreakdown(
      usage({
        categories: [
          row({ id: "system_prompt", kind: "used", tokens: 3_000 }),
          row({ kind: "used", tokens: 55 }),
        ],
      }),
    );
    expect(breakdown?.coverage).toBe("partial");
  });

  it("#290/AC-1 yields no breakdown when no row survives", () => {
    expect(claudeContextBreakdown(usage()).breakdown).toBeUndefined();
    expect(
      claudeContextBreakdown(
        usage({ categories: [row({ id: "future_row" as never, kind: "used", tokens: 1 })] }),
      ).breakdown,
    ).toBeUndefined();
  });

  it("#290/AC-1 marks only the rows that have items behind them", () => {
    const { breakdown } = claudeContextBreakdown(
      usage({
        categories: allRows,
        memoryFiles: [{ path: "/a/CLAUDE.md", type: "Project", tokens: 2_500 }],
        agents: [{ agentType: "reviewer", source: "project", tokens: 1_500 }],
      }),
    );
    const withItems = breakdown?.categories.filter((c) => c.hasItems === true).map((c) => c.id);
    expect(withItems).toEqual(["custom_agents", "memory_files"]);
  });

  it("#290/AC-1 reports the auto-compaction threshold only when Claude reports it and compaction is on", () => {
    expect(
      claudeContextBreakdown(usage({ autoCompactThreshold: 117_000 })).autoCompactThreshold,
    ).toBe(117_000);
    expect(claudeContextBreakdown(usage()).autoCompactThreshold).toBeUndefined();
    expect(
      claudeContextBreakdown(usage({ autoCompactThreshold: 117_000, isAutoCompactEnabled: false }))
        .autoCompactThreshold,
    ).toBeUndefined();
  });
});

describe("claudeContextDetail", () => {
  it("#290/AC-3 labels memory files by file name and scope, never by path", () => {
    const detail = claudeContextDetail(
      usage({
        memoryFiles: [
          { path: "/Users/alice/work/app/CLAUDE.md", type: "Project", tokens: 1_500 },
          { path: "C:\\Users\\bob\\.claude\\CLAUDE.md", type: "User", tokens: 1_000 },
        ],
      }),
      "memory_files",
    );
    expect(detail).toEqual({
      category: "memory_files",
      items: [
        { label: "CLAUDE.md (Project)", tokens: 1_500 },
        { label: "CLAUDE.md (User)", tokens: 1_000 },
      ],
    });
  });

  it("#290/AC-3 groups loaded MCP tools by server and leaves deferred tools out", () => {
    const detail = claudeContextDetail(
      usage({
        mcpTools: [
          { name: "mcp__github__list_prs", serverName: "github", tokens: 200, isLoaded: true },
          { name: "mcp__github__create_issue", serverName: "github", tokens: 300 },
          { name: "mcp__github__deferred", serverName: "github", tokens: 999, isLoaded: false },
          { name: "mcp__slack__post", serverName: "slack", tokens: 100 },
        ],
      }),
      "mcp_tools",
    );
    expect(detail?.items).toEqual([
      {
        label: "github",
        tokens: 500,
        children: [
          { label: "create_issue", tokens: 300 },
          { label: "list_prs", tokens: 200 },
        ],
      },
      { label: "slack", tokens: 100, children: [{ label: "post", tokens: 100 }] },
    ]);
  });

  it("#290/AC-3 carries agents and skills with label and tokens only", () => {
    const input = usage({
      agents: [
        {
          agentType: "reviewer",
          source: "plugin",
          pluginId: "secret-plugin@market",
          path: "/Users/alice/.claude/agents/reviewer.md",
          tokens: 400,
        },
      ],
      skills: {
        totalSkills: 1,
        includedSkills: 1,
        tokens: 90,
        skillFrontmatter: [
          {
            name: "deploy",
            source: "plugin",
            pluginId: "secret-plugin@market",
            path: "/Users/alice/.claude/skills/deploy/SKILL.md",
            tokens: 90,
          },
        ],
      },
    });
    const agents = claudeContextDetail(input, "custom_agents");
    const skills = claudeContextDetail(input, "skills");
    expect(agents?.items).toEqual([{ label: "reviewer", tokens: 400 }]);
    expect(skills?.items).toEqual([{ label: "deploy", tokens: 90 }]);
    const wire = JSON.stringify([agents, skills]);
    expect(wire).not.toContain("secret-plugin");
    expect(wire).not.toContain("/Users/alice");
  });

  it("#290/AC-3 caps children and labels to the contract limits and counts what it left out", () => {
    const mcpTools = Array.from({ length: 600 }, (_, index) => ({
      name: `tool_${index}`,
      serverName: "big",
      tokens: index + 1,
    }));
    const [server] = claudeContextDetail(usage({ mcpTools }), "mcp_tools")?.items ?? [];
    expect(server?.children).toHaveLength(500);
    expect(server?.children?.[0]?.tokens).toBe(600);
    expect(server?.omittedCount).toBe(100);
    expect(server?.omittedTokens).toBe((100 * 101) / 2);

    const long = claudeContextDetail(
      usage({ agents: [{ agentType: "a".repeat(900), source: "project", tokens: 1 }] }),
      "custom_agents",
    );
    expect(long?.items[0]?.label).toHaveLength(512);
  });
});
