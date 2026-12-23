import { ThreadTag, threadTagProblem, THREAD_TAG_MAX_LENGTH } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  capThreadList,
  countThreadTags,
  THREAD_SEARCH_RESULT_LIMIT,
  parseThreadTagQuery,
  suggestThreadTags,
  tagCaseVariant,
  tagsNear,
  threadsWithTag,
} from "./threadTags.ts";

const isThreadTag = Schema.is(ThreadTag);

describe("parseThreadTagQuery", () => {
  it.each([
    ["#cliente-x", "cliente-x"],
    ["  #cliente-x  ", "cliente-x"],
    ["#entrega com espaço", "entrega com espaço"],
    ["#", ""],
    ["#  ", ""],
    ["##x", "#x"],
  ])("reads %j as the tag %j", (query, tag) => {
    expect(parseThreadTagQuery(query)).toEqual({ tag });
  });

  it.each(["foo #bar", "", "   ", "cliente", "x#"])("leaves %j as a text search", (query) => {
    expect(parseThreadTagQuery(query)).toBeNull();
  });
});

describe("tag matching", () => {
  const threads = [
    { id: "a", tags: ["cliente-x", "urgente"] },
    { id: "b", tags: ["Cliente-X"] },
    { id: "c", tags: ["cliente-xy"] },
    { id: "d" },
  ];

  it("matches the exact, case-sensitive tag and nothing for an empty one", () => {
    expect(threadsWithTag(threads, "cliente-x").map((thread) => thread.id)).toEqual(["a"]);
    expect(threadsWithTag(threads, "")).toEqual([]);
  });

  it("counts tags by use, then name, and narrows to near matches or falls back to all", () => {
    const counts = countThreadTags(threads);
    expect(counts.map((entry) => entry.tag)).toEqual([
      "cliente-x",
      "Cliente-X",
      "cliente-xy",
      "urgente",
    ]);
    expect(tagsNear(counts, "CLIENTE").map((entry) => entry.tag)).toEqual([
      "cliente-x",
      "Cliente-X",
      "cliente-xy",
    ]);
    expect(tagsNear(counts, "nao-existe")).toEqual(counts);
    expect(tagsNear(counts, "")).toEqual(counts);
  });
});

describe("tag editing", () => {
  it("finds a case variant only when no exact spelling exists", () => {
    expect(tagCaseVariant("cliente-x", ["Cliente-X", "urgente"])).toBe("Cliente-X");
    expect(tagCaseVariant("cliente-x", ["Cliente-X", "cliente-x"])).toBeNull();
    expect(tagCaseVariant("novo", ["Cliente-X"])).toBeNull();
  });

  it("suggests tags other chats use, narrowed by the draft, without held or pending ones", () => {
    const counts = [
      { tag: "cliente-x", count: 3 },
      { tag: "Cliente-X", count: 1 },
      { tag: "legado", count: 1 },
      { tag: "frontend", count: 1 },
    ];
    expect(
      suggestThreadTags(counts, { draft: "CLI", held: ["frontend"], pending: ["legado"] }),
    ).toEqual([
      { tag: "cliente-x", count: 3 },
      { tag: "Cliente-X", count: 1 },
    ]);
    const many = Array.from({ length: 9 }, (_, index) => ({ tag: `t${index}`, count: 1 }));
    expect(suggestThreadTags(many, { draft: "", held: [], pending: [] })).toHaveLength(6);
  });

  it("applies the contract's tag rule", () => {
    for (const value of ["a", "x".repeat(THREAD_TAG_MAX_LENGTH), "x".repeat(65), "a\nb", "a\tb"]) {
      expect(threadTagProblem(value) === null).toBe(isThreadTag(value));
    }
    expect(threadTagProblem("x".repeat(65))).toBe("too-long");
    expect(threadTagProblem("a\nb")).toBe("multiline");
  });
});

describe("capThreadList", () => {
  it("keeps the first chats up to the shared limit and counts the rest", () => {
    const threads = Array.from({ length: THREAD_SEARCH_RESULT_LIMIT + 7 }, (_, index) => ({
      id: index,
    }));
    const { shown, hiddenCount } = capThreadList(threads, THREAD_SEARCH_RESULT_LIMIT);
    expect(shown).toEqual(threads.slice(0, THREAD_SEARCH_RESULT_LIMIT));
    expect(hiddenCount).toBe(7);
    expect(capThreadList(threads.slice(0, 3), THREAD_SEARCH_RESULT_LIMIT)).toEqual({
      shown: threads.slice(0, 3),
      hiddenCount: 0,
    });
  });
});
