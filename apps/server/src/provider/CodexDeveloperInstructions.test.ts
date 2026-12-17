import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});

it("routes Auto work through canonical delegates within the Codex context cap", () => {
  const entries = Object.values(
    buildCodexAdditionalContext(
      { model: "test" },
      { browser: false, device: false, frameworkRole: true, frameworkAuto: true },
    ),
  );
  const text = entries.map((entry) => entry.value).join("\n");
  NodeAssert.ok(
    text.includes(
      "Ahrena Auto routes each request by its own routing criteria; it does not do a specialist's work with native tools or native subagents",
    ),
  );
  NodeAssert.ok(!text.includes("Every work request requires a canonical specialist"));
  NodeAssert.ok(!text.includes("Ordinary coding tasks need no T3 tools"));
  for (const entry of entries)
    NodeAssert.ok(Buffer.byteLength(entry.value) <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES);
});
