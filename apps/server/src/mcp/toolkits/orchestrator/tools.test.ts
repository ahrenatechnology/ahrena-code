import { expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { advertisedJsonSchema } from "../../advertisedJsonSchema.ts";
import { ProjectToolkit } from "../project/tools.ts";
import { OrchestratorToolkit } from "./tools.ts";

/** Every `title` property a tool's advertised input schema declares, however deep. */
const advertisedTitleDescriptions = (node: unknown): ReadonlyArray<string> => {
  if (node === null || typeof node !== "object") return [];
  const record = node as Record<string, unknown>;
  const own: Array<string> = [];
  const properties = record.properties;
  if (properties !== null && typeof properties === "object") {
    const title = (properties as Record<string, unknown>).title;
    const description =
      title !== null && typeof title === "object"
        ? (title as Record<string, unknown>).description
        : undefined;
    if (typeof description === "string") own.push(description);
  }
  return [...own, ...Object.values(record).flatMap(advertisedTitleDescriptions)];
};

it.each([
  ["delegate_task", OrchestratorToolkit.tools.delegate_task],
  ["create_threads", OrchestratorToolkit.tools.create_threads],
  ["ahrena_thread_launch", ProjectToolkit.tools.ahrena_thread_launch],
])(
  "#551/AC-6 %s asks for a subject title with the issue number, in the user's language",
  (_name, tool) => {
    const descriptions = advertisedTitleDescriptions(advertisedJsonSchema(tool));
    expect(descriptions.length).toBeGreaterThan(0);
    for (const description of descriptions) {
      expect(description).toContain("issue number");
      expect(description).toContain("in the user's language");
    }
  },
);

it("refuses a ahrena_thread_update whose fields do not fit its action", () => {
  const decode = Schema.decodeUnknownExit(
    OrchestratorToolkit.tools.ahrena_thread_update.parametersSchema,
  );
  expect(Exit.isFailure(decode({ action: "rename" }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "regenerate_title", title: "New" }))).toBe(true);
  expect(Exit.isSuccess(decode({ action: "rename", title: "New", environmentId: undefined }))).toBe(
    true,
  );

  const tags = { add: ["urgent"] };
  expect(Exit.isFailure(decode({ action: "update_tags" }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "rename", title: "New", tags }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "update_tags", title: "New", tags }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "update_tags", tags: { add: [], remove: [] } }))).toBe(
    true,
  );
  // The overlap is judged after the tags are trimmed.
  expect(
    Exit.isFailure(decode({ action: "update_tags", tags: { add: ["a"], remove: [" a "] } })),
  ).toBe(true);
  expect(
    Exit.isSuccess(decode({ action: "update_tags", tags: { add: ["a"], remove: ["b"] } })),
  ).toBe(true);
});

it("#805/AC-1 #800/AC-1 delegate_task takes a noCanonicalFit decision in place of an agentSelection", () => {
  const tool = OrchestratorToolkit.tools.delegate_task;
  const decode = Schema.decodeUnknownSync(tool.parametersSchema);
  const noCanonicalFit = { competence: "tax law", reason: "No listed card covers tax law." };
  expect(decode({ task: "Research", noCanonicalFit })).toMatchObject({ noCanonicalFit });
  expect(decode({ task: "Research" })).not.toHaveProperty("noCanonicalFit");
  expect(() => decode({ task: "Research", noCanonicalFit: { competence: "tax law" } })).toThrow();
  const advertised = advertisedJsonSchema(tool) as {
    readonly properties: Record<string, { readonly required?: ReadonlyArray<string> }>;
  };
  expect(advertised.properties.noCanonicalFit?.required).toEqual(["competence", "reason"]);
});
