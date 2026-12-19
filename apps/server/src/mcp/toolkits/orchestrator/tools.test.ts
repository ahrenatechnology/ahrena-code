import { expect, it } from "@effect/vitest";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { OrchestratorToolkit } from "./tools.ts";

it("refuses a ahrena_thread_update whose fields do not fit its action", () => {
  const decode = Schema.decodeUnknownExit(
    OrchestratorToolkit.tools.ahrena_thread_update.parametersSchema,
  );
  expect(Exit.isFailure(decode({ action: "rename" }))).toBe(true);
  expect(Exit.isFailure(decode({ action: "regenerate_title", title: "New" }))).toBe(true);
  expect(Exit.isSuccess(decode({ action: "rename", title: "New", environmentId: undefined }))).toBe(
    true,
  );
});

it("refuses ahrena_thread_update tags that do not fit update_tags", () => {
  const decode = Schema.decodeUnknownExit(
    OrchestratorToolkit.tools.ahrena_thread_update.parametersSchema,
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
