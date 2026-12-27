import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { WorkflowBuiltInDefinition, WorkflowRun } from "./workflow.ts";

const encodeWorkflowBuiltInDefinition = Schema.encodeSync(WorkflowBuiltInDefinition);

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

describe("WorkflowBuiltInDefinition label", () => {
  const builtIn = { name: "develop-issue", version: 1, payload: {} };
  const labelled = { ...builtIn, label: "Desenvolver issue" };
  const decode = Schema.decodeUnknownSync(WorkflowBuiltInDefinition);

  it("#704/AC-1 decodes and encodes the name the screen shows", () => {
    expect(decode(labelled)).toEqual(labelled);
    expect(encodeWorkflowBuiltInDefinition(decode(labelled))).toEqual(labelled);
  });

  it("#704/AC-1 still decodes what a server without labels sends", () => {
    expect(decode(builtIn)).toEqual(builtIn);
  });
});
