import "~/index.css";
import type { KnowledgeAction, OwnedMemoryResult } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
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
