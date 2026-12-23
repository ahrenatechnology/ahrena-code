import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { WorkflowRun } from "./workflow.ts";

const stored = {
  runId: "run-1",
  workflow: "release",
  version: 1,
  title: "release run-1",
  status: "completed",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: "2026-11-20T00:00:00.000Z",
  updatedAt: "2026-11-20T00:00:00.000Z",
  endedAt: null,
};
const decode = Schema.decodeUnknownSync(WorkflowRun);

describe("WorkflowRun starter", () => {
  it("#670/AC-3 decodes a run with a starter and one without", () => {
    const starter = { startedBy: "Laptop", startedBySession: "session-laptop" };
    expect(decode({ ...stored, ...starter })).toMatchObject(starter);
    expect(decode(stored)).toEqual(stored);
  });
});
