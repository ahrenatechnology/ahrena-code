import { expect, it } from "vite-plus/test";
import { learningPath, memoryLayerScope, ownedMemoryScope } from "./ownedMemoryScope.ts";

it("#698/AC-1 keeps exact UTF-8 project coordinates across sessions", () => {
  const first = ownedMemoryScope("pão");
  expect(ownedMemoryScope("pão")).toEqual(first);
  expect(first.project).toMatch(/^p-[a-f0-9]{64}$/);
  expect(ownedMemoryScope("pão")).not.toEqual(first);
  expect(ownedMemoryScope("Pão")).not.toEqual(first);
});

it("#698/AC-3 creates immutable learning paths outside the import tree", () => {
  const path = learningPath("Feedback: use fixtures");
  expect(path).toMatch(/^learnings\/[0-9a-f]{64}\.md$/);
  expect(learningPath("Feedback: use fixtures")).toBe(path);
  expect(learningPath("Feedback: use examples")).not.toBe(path);
});

it("#1032/AC-1 #1032/AC-2 gives every project one global scope and keeps each project apart", () => {
  const global = memoryLayerScope("global", "a");
  expect(memoryLayerScope("global", "b")).toEqual(global);
  expect(global).toEqual({ workspace: "ahrena", project: "global" });
  expect(memoryLayerScope("project", "a")).toEqual(ownedMemoryScope("a"));
  expect(memoryLayerScope("project", "a")).not.toEqual(memoryLayerScope("project", "b"));
});
