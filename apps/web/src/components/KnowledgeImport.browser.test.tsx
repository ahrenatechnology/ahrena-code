import "~/index.css";
import type { KnowledgeAction, OwnedMemoryResult } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { auditAccessibility } from "../../test/axe";
import { render } from "../../test/render";
import { KnowledgeImport } from "./KnowledgeImport";

const grantId = "12345678-1234-4234-8234-123456789abc";

it("#786/AC-4 sends only explicit decisions and clears the review on an uncertain reply", async () => {
  const selection: KnowledgeAction["selection"] = {
    source: "git",
    from: 1,
    to: 2,
    categories: ["lesson"],
    provider: "local",
    destination: "project",
  };

  const commands: KnowledgeAction["command"][] = [];
  const run = async (
    action: KnowledgeAction | { kind: "knowledgeSources" },
  ): Promise<OwnedMemoryResult> => {
    if (action.kind === "knowledgeSources")
      return {
        status: "knowledgeSources",
        sources: [{ selection, grantId, generation: 2, phase: "complete", cursor: 2, batch: 1 }],
      };
    expect(action.selection).toEqual(selection);
    commands.push(action.command);
    if (action.command.kind === "review" && action.command.decision === "reject")
      return { status: "unavailable", correlationId: "hidden-diagnostic" };
    return {
      status: "knowledgeProgress",
      grantId,
      generation: 2,
      phase: "complete",
      cursor: 2,
      batch: 1,
      ...(action.command.kind === "status" && action.command.afterId === undefined
        ? { nextAfterId: 1 }
        : {}),
      pending: (action.command.kind === "status" && action.command.afterId === undefined
        ? [1]
        : [2]
      ).map((id) => ({
        id,
        category: "lesson",
        summary: "Suggestion " + id,
        relation: id === 1 ? "current" : "superseded",
        occurredAt: 1,
        reference: "a".repeat(64),
        author: "b".repeat(64),
        fingerprint: "c".repeat(64),
      })),
    };
  };

  await using screen = await render(
    <KnowledgeImport
      project={{ title: "Orbit", label: "Synthetic" }}
      scope="synthetic-review"
      run={run}
      denied={vi.fn()}
      close={vi.fn()}
    />,
  );
  expect(commands).toHaveLength(0);
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("Git").click();
  await screen.getByRole("button", { name: /Open review/ }).click();
  await button("Load more").click();
  await expect.element(screen.getByText("Suggestion 2")).toBeVisible();
  await button("Edit").click();
  const input = screen.getByRole("textbox", { name: "Edit suggestion" });
  await input.fill("   ");
  await expect.element(button("Accept")).toBeDisabled();
  await input.fill("  Revised claim  ");
  expect(commands).toEqual([{ kind: "status" }, { kind: "status", afterId: 1 }]);
  await button("Accept").click();
  await expect.element(button("Accept")).not.toBeInTheDocument();
  await button("Reject").click();
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByText("hidden-diagnostic")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Suggestion 2")).not.toBeInTheDocument();
  expect(commands.slice(2)).toEqual([
    { kind: "review", id: 1, decision: "accept", edit: "Revised claim" },
    { kind: "review", id: 2, decision: "reject" },
  ]);
});

it("#786/AC-4 revokes a remote analysis without reading proposals or starting a job", async () => {
  const selection: KnowledgeAction["selection"] = {
    source: "git",
    from: 1,
    to: 2,
    categories: ["lesson"],
    provider: "local",
    destination: "project",
  };
  const commands: KnowledgeAction["command"][] = [];
  const run = async (
    action: KnowledgeAction | { kind: "knowledgeSources" },
  ): Promise<OwnedMemoryResult> => {
    if (action.kind === "knowledgeSources")
      return {
        status: "knowledgeSources",
        sources: [
          { selection, grantId, generation: 7, phase: "complete", cursor: 2, batch: 1 },
          {
            selection: { ...selection, source: "adr" },
            grantId: "98765432-1234-4234-8234-123456789abc",
            generation: 7,
            phase: "complete",
            cursor: 2,
            batch: 1,
          },
        ],
      };
    expect(action.selection).toEqual(selection);
    commands.push(action.command);
    return {
      status: "knowledgeProgress",
      grantId,
      generation: 7,
      phase: "revoked",
      cursor: 2,
      batch: 1,
      pending: [],
    };
  };
  await using screen = await render(
    <KnowledgeImport
      project={{ title: "Orbit", label: "Synthetic" }}
      scope="remote"
      run={run}
      denied={vi.fn()}
      close={vi.fn()}
    />,
  );
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("ADRs").click();
  await button("Revoke access").click();
  await expect.element(button("Confirm revocation")).toBeVisible();
  await button("Change scope").click();
  await button("Git").click();
  await expect.element(button("Confirm revocation")).not.toBeInTheDocument();
  await button("Revoke access").click();
  expect(commands).toEqual([]);
  await button("Confirm revocation").click();
  await expect.element(screen.getByText("Access revoked")).toBeVisible();
  expect(commands).toEqual([{ kind: "revoke", grantId }]);
});

it("#786/AC-4 scopes a cancelled job to its environment and project and waits for Resume", async () => {
  const selection: KnowledgeAction["selection"] = {
    source: "git",
    from: 1,
    to: 2,
    categories: ["lesson"],
    provider: "local",
    destination: "project",
  };
  const commands: KnowledgeAction["command"][] = [];
  function view(scope: string) {
    const run = async (
      action: KnowledgeAction | { kind: "knowledgeSources" },
    ): Promise<OwnedMemoryResult> => {
      if (action.kind === "knowledgeSources")
        return {
          status: "knowledgeSources",
          sources:
            scope === "a/one"
              ? [{ selection, grantId, generation: 7, phase: "cancelled", cursor: 2, batch: 1 }]
              : [],
        };
      commands.push(action.command);
      return {
        status: "knowledgeProgress",
        grantId,
        generation: 7,
        phase: "complete",
        cursor: 2,
        batch: 1,
        pending: [],
      };
    };
    return (
      <KnowledgeImport
        project={{ title: "Orbit", label: "Synthetic" }}
        scope={scope}
        run={run}
        denied={vi.fn()}
        close={vi.fn()}
      />
    );
  }
  await using screen = await render(view("a/one"));
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("Git").click();
  await expect.element(button("Resume")).toBeVisible();
  await button("Revoke access").click();
  await expect.element(button("Confirm revocation")).toBeVisible();
  await screen.rerender(view("b/one"));
  await expect.element(button("Confirm revocation")).not.toBeInTheDocument();
  await expect.element(button("Resume")).not.toBeInTheDocument();
  await expect.element(button("Git")).not.toBeInTheDocument();
  await screen.rerender(view("a/one"));
  await button("Git").click();
  expect(commands).toEqual([]);
  await button("Resume").click();
  await expect.element(screen.getByRole("button", { name: /Open review/ })).toBeVisible();
  expect(commands).toEqual([{ kind: "resume" }]);
  await button("Revoke access").click();
  await expect.element(button("Confirm revocation")).toBeVisible();
  await screen.rerender(view("a/two"));
  await expect.element(button("Confirm revocation")).not.toBeInTheDocument();
  expect(commands).toEqual([{ kind: "resume" }]);
  await expect.element(screen.getByRole("button", { name: /Open review/ })).not.toBeInTheDocument();
  await expect.element(button("Git")).not.toBeInTheDocument();
});

it("#786/AC-5 discards an open revocation when polling finds a different grant at the same generation", async () => {
  const selection: KnowledgeAction["selection"] = {
    source: "git",
    from: 1,
    to: 2,
    categories: ["lesson"],
    provider: "local",
    destination: "project",
  };
  const commands: KnowledgeAction["command"][] = [];
  const next = Promise.withResolvers<OwnedMemoryResult>();
  const run = async (
    action: KnowledgeAction | { kind: "knowledgeSources" },
  ): Promise<OwnedMemoryResult> => {
    if (action.kind === "knowledgeSources")
      return {
        status: "knowledgeSources",
        sources: [{ selection, grantId, generation: 7, phase: "running", cursor: 2, batch: 1 }],
      };
    commands.push(action.command);
    return next.promise;
  };
  await using screen = await render(
    <KnowledgeImport
      project={{ title: "Orbit", label: "Synthetic" }}
      scope="remote"
      run={run}
      denied={vi.fn()}
      close={vi.fn()}
    />,
  );
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("Git").click();
  await button("Revoke access").click();
  await expect.element(button("Confirm revocation")).toBeVisible();
  next.resolve({
    status: "knowledgeProgress",
    generation: 7,
    grantId: "98765432-1234-4234-8234-123456789abc",
    phase: "complete",
    cursor: 3,
    batch: 2,
    pending: [],
  });
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(button("Confirm revocation")).not.toBeInTheDocument();
  expect(commands).toEqual([{ kind: "status" }]);
});

const linearPreview = { account: "synthetic", directory: "Synthetic team", digest: "d".repeat(64) };

async function chooseLinear() {
  for (const [name, option] of [
    ["Date range", "Last 7 days"],
    ["Provider", "Local"],
  ] as const) {
    await page.getByRole("combobox", { name }).click();
    await page.getByRole("option", { name: option }).click();
  }
  await page.getByRole("checkbox", { name: "Linear", exact: true }).click();
  await page.getByRole("checkbox", { name: "Decisions" }).click();
  await page.getByRole("button", { name: "Preview scope", exact: true }).click();
}

it("#1144/AC-1 lists Linear and says when the environment has no Linear connection", async () => {
  let connected = false;
  const commands: KnowledgeAction["command"][] = [];
  const run = async (
    action: KnowledgeAction | { kind: "knowledgeSources" },
  ): Promise<OwnedMemoryResult> => {
    if (action.kind === "knowledgeSources") return { status: "knowledgeSources", sources: [] };
    expect(action.selection.source).toBe("linear");
    commands.push(action.command);
    return connected
      ? { status: "knowledgePreview", ...linearPreview }
      : { status: "notConnected" };
  };
  await using _screen = await render(
    <KnowledgeImport
      project={{ title: "Orbit", label: "Synthetic" }}
      scope="linear"
      run={run}
      denied={vi.fn()}
      close={vi.fn()}
    />,
  );
  await chooseLinear();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Linear is not connected for this project. Connect it in Settings.");
  connected = true;
  await page.getByRole("button", { name: "Preview scope", exact: true }).click();
  await expect.element(page.getByText("Synthetic team")).toBeVisible();
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
  expect(commands).toEqual([{ kind: "preview" }, { kind: "preview" }]);
});

it("#1144/AC-2 #1144/AC-3 #1144/AC-4 #1174/AC-1 #1174/AC-2 #1174/AC-3 shows a paused import's resume time and skips, and cancels or revokes it", async () => {
  const resumeAt = Date.UTC(2100, 0, 1);
  const commands: KnowledgeAction["command"][] = [];
  const skipped = (["rate_limit", "rate_limit", "permission"] as const).map((limit, at) => ({
    reference: String(at).repeat(64),
    limit,
    skippedAt: at,
  }));
  const run = async (
    action: KnowledgeAction | { kind: "knowledgeSources" },
  ): Promise<OwnedMemoryResult> => {
    if (action.kind === "knowledgeSources") return { status: "knowledgeSources", sources: [] };
    const { command } = action;
    commands.push(command);
    if (command.kind === "preview") return { status: "knowledgePreview", ...linearPreview };
    const progress = {
      status: "knowledgeProgress",
      grantId,
      generation: 3,
      cursor: 40,
      batch: 2,
    } as const;
    if (command.kind === "start")
      return { ...progress, phase: "paused", resumeAt, skipped, pending: [] };
    if (command.kind === "cancel") return { ...progress, phase: "cancelled", skipped, pending: [] };
    if (command.kind === "resume") return { ...progress, phase: "paused", skipped, pending: [] };
    return { ...progress, phase: "revoked", pending: [] };
  };
  await using screen = await render(
    <KnowledgeImport
      project={{ title: "Orbit", label: "Synthetic" }}
      scope="paused"
      run={run}
      denied={vi.fn()}
      close={vi.fn()}
    />,
  );
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await chooseLinear();
  await page.getByRole("checkbox", { name: /activate/i }).click();
  await page.getByRole("checkbox", { name: /authorize/i }).click();
  await button("Start analysis").click();
  await expect.element(page.getByText(/^Resumes at /)).toBeVisible();
  await expect.element(page.getByText("3 items skipped by a limit")).toBeVisible();
  await expect.element(page.getByText("Rate limit reached · 2")).toBeVisible();
  await expect.element(page.getByText("No permission to read · 1")).toBeVisible();
  await expect.element(button("Resume")).not.toBeInTheDocument();
  expect(await auditAccessibility(screen.container)).toEqual([]);
  await button("Cancel analysis").click();
  await expect.element(button("Resume")).toBeVisible();
  await button("Resume").click();
  await expect.element(page.getByText(/^Resumes at /)).not.toBeInTheDocument();
  await expect.element(button("Resume")).toBeVisible();
  await expect.element(button("Cancel analysis")).toBeVisible();
  await button("Revoke access").click();
  await expect
    .element(
      page.getByText(
        "Revoke access to this source? The import stops reading it. Accepted memories stay stored and in history, and recall keeps using them.",
      ),
    )
    .toBeVisible();
  await button("Confirm revocation").click();
  await expect.element(page.getByText("Access revoked")).toBeVisible();
  await expect
    .element(
      page.getByText(
        "The import stopped reading this source. Its accepted memories stay stored and in history, and recall keeps using them.",
      ),
    )
    .toBeVisible();
  expect(commands.slice(1).map((command) => command.kind)).toEqual([
    "start",
    "cancel",
    "resume",
    "revoke",
  ]);
});
