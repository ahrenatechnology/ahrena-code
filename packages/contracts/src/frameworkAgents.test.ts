import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  FRAMEWORK_AGENTS,
  FRAMEWORK_REVISION,
  FrameworkAgentSelection,
  FrameworkSpecialistSelection,
} from "./frameworkAgents.ts";
import { FrameworkAutoState } from "./orchestrationV2.ts";

const REMOVED = {
  "ahrena-engineering-backend:hephaestus": "ahrena-engineering-backend:apollo",
  "ahrena-engineering-python:pythia": "ahrena-engineering-backend:apollo",
  "ahrena-engineering-typescript:proteus": "ahrena-engineering-backend:apollo",
  "ahrena-engineering-go:ariadne": "ahrena-engineering-backend:apollo",
  "ahrena-engineering-rust:talos": "ahrena-engineering-backend:apollo",
  "ahrena-engineering-frontend:aglaia": "ahrena-engineering-frontend:iris",
  "ahrena-engineering-aws:atlas": "ahrena-engineering-devops:helios",
  "ahrena-engineering-azure:ouranos": "ahrena-engineering-devops:helios",
  "ahrena-engineering-gcp:hyperion": "ahrena-engineering-devops:helios",
  "ahrena-engineering-terraform:gaia": "ahrena-engineering-devops:helios",
};
const PREVIOUS_REVISION = "116a84a87e22d50f5a482dbf5645dfa360f75edb";
const decode = Schema.decodeUnknownSync(FrameworkAgentSelection);
const decodeCanonical = Schema.decodeUnknownSync(FrameworkSpecialistSelection);
const decodeStored = Schema.decodeSync(FrameworkAutoState.fields.activeAgent);

describe("framework agent catalog", () => {
  it("#703/AC-2 lists none of the removed agents, by id or by name", () => {
    const listed = FRAMEWORK_AGENTS.flatMap((agent) => [agent.id as string, agent.name]);
    const removed = Object.keys(REMOVED).flatMap((id) => [id, id.split(":")[1]!]);
    expect(listed.filter((value) => removed.includes(value))).toEqual([]);
  });

  it("#703/AC-1 types the builders that cannot delegate as executors", () => {
    const builders = FRAMEWORK_AGENTS.filter((agent) =>
      ["apollo", "clio", "iris"].includes(agent.name),
    );
    expect(builders.map((agent) => agent.type.id)).toEqual(["executor", "executor", "executor"]);
  });

  it("#703/AC-2 reads a saved selection of a removed agent as its successor", () => {
    for (const [id, successor] of Object.entries(REMOVED)) {
      for (const revision of [
        PREVIOUS_REVISION,
        FRAMEWORK_REVISION,
        "2cd767a91e23f6384ee072d19eed7ee246b77fcc",
      ]) {
        expect(decode({ id, revision }), `${id} at ${revision}`).toEqual({
          id: successor,
          revision: FRAMEWORK_REVISION,
        });
      }
    }
  });

  it("#703/AC-2 reads a stored Auto state that names removed agents", () => {
    const state = decodeStored({
      id: "ahrena-engineering-backend:hephaestus",
      revision: PREVIOUS_REVISION,
    });
    expect(state.id).toBe("ahrena-engineering-backend:apollo");
  });

  it("#703/AC-2 never offers a removed agent to a model-facing input", () => {
    for (const id of Object.keys(REMOVED))
      expect(() => decodeCanonical({ id, revision: FRAMEWORK_REVISION }), id).toThrow();
  });
});
