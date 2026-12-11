import { describe, expect, it } from "vite-plus/test";
import { OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";

import { isAutoSpecialistAction } from "./autoOutcome.ts";

const decodeItem = Schema.decodeUnknownSync(OrchestrationV2TurnItem);

const item = (toolName: string, input: unknown = {}) =>
  decodeItem({
    id: "item-1",
    threadId: "thread-1",
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 0,
    status: "completed",
    title: null,
    startedAt: null,
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-12-11T00:00:00Z"),
    type: "dynamic_tool",
    toolName,
    input,
  });

describe("Auto coordination tool aliases", () => {
  it.each(["read", "list", "send"])(
    "keeps canonical and legacy thread %s calls as coordination",
    (action) => {
      for (const prefix of ["ahrena", "t3"]) {
        const name = `${prefix}_thread_${action}`;
        expect(isAutoSpecialistAction(item(name))).toBe(false);
        expect(isAutoSpecialistAction(item(`mcp__ahrena-code__${name}`))).toBe(false);
        expect(isAutoSpecialistAction(item("tool_call", { name }))).toBe(false);
      }
    },
  );

  it("keeps specialist tools and unknown proxy targets classified as work", () => {
    expect(isAutoSpecialistAction(item("ahrena_project_create"))).toBe(true);
    expect(isAutoSpecialistAction(item("tool_call", { name: "ahrena_project_create" }))).toBe(true);
    expect(isAutoSpecialistAction(item("tool_call", {}))).toBe(true);
  });
});
