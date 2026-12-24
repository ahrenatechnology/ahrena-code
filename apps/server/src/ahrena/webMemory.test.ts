import { assert, describe, it } from "@effect/vitest";

import { resultMayHoldMemory, resultTexts } from "./webMemory.ts";

describe("web memory", () => {
  it("#690/AC-4 reads the text a tool answered with as JSON", () => {
    assert.include(
      resultTexts([{ type: "text", text: JSON.stringify({ body: "orchid tiger" }) }]),
      "orchid tiger",
    );
  });

  it("#690/AC-4 takes a read of a memory store, and no other read, for memory text", () => {
    assert.isTrue(resultMayHoldMemory("mcp__ai-memory__memory_read_page", {}, undefined));
    assert.isFalse(resultMayHoldMemory("Read", { file_path: "/tmp/notes.md" }, "/no/projects"));
  });
});
