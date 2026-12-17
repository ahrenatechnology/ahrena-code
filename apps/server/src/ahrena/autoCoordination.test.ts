import { describe, expect, it } from "vite-plus/test";
import { MessageId, NodeId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  autoCoordinationPrompt,
  isAnswerShapedReply,
  latestQuestionTask,
  shortReplyBypassesModel,
} from "./autoCoordination.ts";

const question = "Found three gaps.\n\nQuais destes itens vamos resolver e documentar?\n";
const at = (iso: string) => DateTime.makeUnsafe(iso);

const task = (
  id: string,
  overrides: Partial<{
    status: "completed" | "running" | "pending" | "waiting" | "failed" | "idle";
    result: string | null;
    completedAt: string | null;
  }> = {},
) => ({
  id: NodeId.make(id),
  status: overrides.status ?? ("completed" as const),
  result: overrides.result === undefined ? question : overrides.result,
  completedAt:
    overrides.completedAt === null ? null : at(overrides.completedAt ?? "2026-12-15T10:00:00Z"),
});

const reply = (
  text: string,
  attachments: ReadonlyArray<{ name: string }> = [],
  createdAt = "2026-12-15T10:05:00Z",
) => ({ id: MessageId.make("reply"), text, attachments, createdAt: at(createdAt) });

const personMessage = (id: string, createdAt: string, extra: object = {}) => ({
  id: MessageId.make(id),
  createdAt: at(createdAt),
  createdBy: "user" as const,
  ...extra,
});

const child = (
  overrides: Partial<{
    deletedAt: string | null;
    archivedAt: string | null;
    settledAt: string | null;
    settledOverride: "settled" | "active" | null;
  }> = {},
) => ({
  id: ThreadId.make("child"),
  deletedAt: overrides.deletedAt ? at(overrides.deletedAt) : null,
  archivedAt: overrides.archivedAt ? at(overrides.archivedAt) : null,
  settledAt: overrides.settledAt ? at(overrides.settledAt) : null,
  settledOverride: overrides.settledOverride ?? null,
});

const evidence = (
  overrides: Partial<{
    userMessages: ReadonlyArray<ReturnType<typeof personMessage>>;
    messagesTruncated: boolean;
    child: ReturnType<typeof child> | null;
  }> = {},
) => ({
  userMessages: overrides.userMessages ?? [
    personMessage("first", "2026-12-15T09:00:00Z"),
    personMessage("reply", "2026-12-15T10:05:00Z"),
  ],
  messagesTruncated: overrides.messagesTruncated ?? false,
  child: overrides.child === undefined ? child() : overrides.child,
});

const bypasses = (
  text: string,
  options: {
    tasks?: ReadonlyArray<ReturnType<typeof task>>;
    attachments?: ReadonlyArray<{ name: string }>;
    evidence?: ReturnType<typeof evidence>;
  } = {},
) => {
  const tasks = options.tasks ?? [task("a")];
  const asked = latestQuestionTask(tasks);
  return asked === undefined
    ? false
    : shortReplyBypassesModel(
        reply(text, options.attachments),
        asked,
        tasks,
        options.evidence ?? evidence(),
      );
};

describe("isAnswerShapedReply", () => {
  it("accepts yes/no words, a single option letter and number lists, ignoring case and accents", () => {
    for (const text of [
      "sim",
      "Não",
      "nao",
      "YES",
      "no",
      "ok",
      "Todos",
      "nenhum",
      "tudo",
      "sim!",
      "B",
      "c.",
      "2",
      "1 e 3",
      "1, 4, 6",
      "2A 3B",
      "1,2 e 5",
    ])
      expect(isAnswerShapedReply(text), text).toBe(true);
  });

  it("rejects anything else", () => {
    for (const text of [
      "pesquisa leões",
      "só o 1 e 3",
      "pode resolver todos menos o terceiro",
      "sim, mas antes mostra o plano",
      "AB",
      "/pend",
      "",
      "   ",
      "talvez",
    ])
      expect(isAnswerShapedReply(text), text).toBe(false);
  });
});

describe("latestQuestionTask", () => {
  it("returns the most recently completed task when its result ends with a question", () => {
    expect(latestQuestionTask([task("a")])?.id).toBe("a");
    expect(latestQuestionTask([task("a", { result: "**Posso seguir?**  \n\n" })])?.id).toBe("a");
    expect(latestQuestionTask([task("a", { result: "Done." })])).toBeUndefined();
    expect(latestQuestionTask([task("a", { result: "Is this ok?\nDone." })])).toBeUndefined();
    expect(latestQuestionTask([task("a", { result: null })])).toBeUndefined();
    const older = task("older", { completedAt: "2026-12-15T09:00:00Z" });
    const newer = task("newer", { completedAt: "2026-12-15T11:00:00Z", result: "Done." });
    expect(latestQuestionTask([older, newer])).toBeUndefined();
    expect(
      latestQuestionTask([task("latest", { completedAt: "2026-12-15T12:00:00Z" }), newer, older])
        ?.id,
    ).toBe("latest");
    expect(latestQuestionTask([task("failed", { status: "failed" }), older])?.id).toBe("older");
  });
});

describe("shortReplyBypassesModel", () => {
  it("decides alone for an answer-shaped reply that is the next person message to a live child", () => {
    expect(bypasses("  todos  ")).toBe(true);
    expect(bypasses("1 e 3")).toBe(true);
    expect(bypasses("Não")).toBe(true);
  });

  it("does not decide when the reply is not answer-shaped", () => {
    expect(bypasses("pesquisa leões")).toBe(false);
    expect(bypasses("só o 1 e 3")).toBe(false);
  });

  it("does not decide when a person wrote in the parent after the question", () => {
    const later = evidence({
      userMessages: [
        personMessage("first", "2026-12-15T09:00:00Z"),
        personMessage("other", "2026-12-15T10:02:00Z"),
        personMessage("reply", "2026-12-15T10:05:00Z"),
      ],
    });
    expect(bypasses("todos", { evidence: later })).toBe(false);
  });

  it("ignores completion wakes, notifications and agent messages after the question", () => {
    const wakes = evidence({
      userMessages: [
        personMessage("first", "2026-12-15T09:00:00Z"),
        personMessage("wake", "2026-12-15T10:01:00Z", {
          delegatedCompletion: { parentRunId: "run", generation: 1, taskIds: ["a"] },
        }),
        personMessage("note", "2026-12-15T10:02:00Z", { notification: {} }),
        personMessage("agent", "2026-12-15T10:03:00Z", { createdBy: "agent" }),
        personMessage("reply", "2026-12-15T10:05:00Z"),
      ],
    });
    expect(bypasses("todos", { evidence: wakes })).toBe(true);
  });

  it("does not decide when the reply predates the question or the window may hide a message", () => {
    const tasks = [task("a", { completedAt: "2026-12-15T10:10:00Z" })];
    expect(bypasses("todos", { tasks })).toBe(false);
    const truncated = evidence({
      userMessages: [personMessage("reply", "2026-12-15T10:05:00Z")],
      messagesTruncated: true,
    });
    expect(bypasses("todos", { evidence: truncated })).toBe(false);
  });

  it("does not decide when the child is settled, archived, deleted or missing", () => {
    for (const gone of [
      child({ settledOverride: "settled" }),
      child({ settledAt: "2026-12-15T10:01:00Z" }),
      child({ archivedAt: "2026-12-15T10:01:00Z" }),
      child({ deletedAt: "2026-12-15T10:01:00Z" }),
      null,
    ])
      expect(bypasses("todos", { evidence: evidence({ child: gone }) })).toBe(false);
  });

  it("does not decide for slash commands, attachments or while another task is active", () => {
    expect(bypasses("todos", { attachments: [{ name: "a.png" }] })).toBe(false);
    for (const status of ["running", "waiting", "pending"] as const)
      expect(bypasses("todos", { tasks: [task("a"), task("b", { status })] })).toBe(false);
  });
});

describe("autoCoordinationPrompt", () => {
  it("answers requests no framework specialist covers instead of delegating them", () => {
    const prompt = autoCoordinationPrompt({ text: "pesquisa sobre leoes", attachments: [] }, []);
    expect(prompt).toContain(
      "When no canonical specialist's specialty covers the request, such as general research, the user's computer or agent configuration, or a personal task, answer it; never delegate it to an engineering specialist.",
    );
    expect(prompt).not.toContain("ended with a question");
  });

  it("names the task whose result ended with a question as a hint", () => {
    const prompt = autoCoordinationPrompt(
      { text: "pesquisa leões", attachments: [] },
      [],
      NodeId.make("asked"),
    );
    expect(prompt).toContain(
      'The latest finished task "asked" ended with a question to the user. If the request answers that question, continue that task; otherwise route the request on its own merits.',
    );
  });
});
