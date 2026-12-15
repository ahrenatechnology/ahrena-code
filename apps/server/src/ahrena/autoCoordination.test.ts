import { describe, expect, it } from "vite-plus/test";
import { NodeId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { autoCoordinationPrompt, shortReplyToQuestionTask } from "./autoCoordination.ts";

const question = "Found three gaps.\n\nQuais destes itens vamos resolver e documentar?\n";

const task = (
  id: string,
  overrides: Partial<{
    status: "completed" | "running" | "pending" | "waiting" | "failed";
    result: string | null;
    completedAt: string | null;
  }> = {},
) => ({
  id: NodeId.make(id),
  status: overrides.status ?? ("completed" as const),
  result: overrides.result === undefined ? question : overrides.result,
  completedAt:
    overrides.completedAt === null
      ? null
      : DateTime.makeUnsafe(overrides.completedAt ?? "2026-12-15T10:00:00Z"),
});

const reply = (text: string, attachments: ReadonlyArray<{ name: string }> = []) => ({
  text,
  attachments,
});

describe("shortReplyToQuestionTask", () => {
  it("routes a short reply to the task that ended with a question", () => {
    expect(shortReplyToQuestionTask(reply("  todos  "), [task("a")])).toBe("a");
    expect(shortReplyToQuestionTask(reply("só o 1 e 3"), [task("a")])).toBe("a");
  });

  it("ignores replies longer than five words, slash commands, empty text and attachments", () => {
    expect(
      shortReplyToQuestionTask(reply("pode resolver todos menos o terceiro"), [task("a")]),
    ).toBe(null);
    expect(shortReplyToQuestionTask(reply("/pend"), [task("a")])).toBe(null);
    expect(shortReplyToQuestionTask(reply("   "), [task("a")])).toBe(null);
    expect(shortReplyToQuestionTask(reply("todos", [{ name: "a.png" }]), [task("a")])).toBe(null);
  });

  it("requires the last non-empty line of the result to end with a question mark", () => {
    expect(shortReplyToQuestionTask(reply("todos"), [task("a", { result: "Done." })])).toBe(null);
    expect(
      shortReplyToQuestionTask(reply("todos"), [task("a", { result: "Is this ok?\nDone." })]),
    ).toBe(null);
    expect(shortReplyToQuestionTask(reply("todos"), [task("a", { result: null })])).toBe(null);
    expect(
      shortReplyToQuestionTask(reply("sim"), [task("a", { result: "**Posso seguir?**  \n\n" })]),
    ).toBe("a");
  });

  it("uses the most recently completed task", () => {
    const older = task("older", { completedAt: "2026-12-15T09:00:00Z" });
    const newer = task("newer", { completedAt: "2026-12-15T11:00:00Z", result: "Done." });
    expect(shortReplyToQuestionTask(reply("todos"), [older, newer])).toBe(null);
    const latestQuestion = task("latest", { completedAt: "2026-12-15T12:00:00Z" });
    expect(shortReplyToQuestionTask(reply("todos"), [latestQuestion, newer, older])).toBe("latest");
    expect(
      shortReplyToQuestionTask(reply("todos"), [task("failed", { status: "failed" }), older]),
    ).toBe("older");
  });

  it("does not route while another task is active", () => {
    expect(
      shortReplyToQuestionTask(reply("todos"), [task("a"), task("b", { status: "running" })]),
    ).toBe(null);
    expect(
      shortReplyToQuestionTask(reply("todos"), [task("a"), task("b", { status: "waiting" })]),
    ).toBe(null);
  });
});

describe("autoCoordinationPrompt", () => {
  it("answers requests no framework specialist covers instead of delegating them", () => {
    const prompt = autoCoordinationPrompt({ text: "pesquisa sobre leoes", attachments: [] }, []);
    expect(prompt).toContain(
      "When no canonical specialist's specialty covers the request, such as general research, the user's computer or agent configuration, or a personal task, answer it; never delegate it to an engineering specialist.",
    );
  });
});
