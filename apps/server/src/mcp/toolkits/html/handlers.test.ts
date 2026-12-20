import { AHRENA_AUTO_ID, type RuntimeMode } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { mayExportFromPath } from "./handlers.ts";

const MODES: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

describe("mayExportFromPath", () => {
  // Claude pre-approves every Ahrena Code tool outside a read-only sandbox, which no Claude thread has,
  // so no prompt stands between a supervised thread and the server reading a page for it.
  it.each(["approval-required", "auto-accept-edits", "auto"] as const)(
    "#501/AC-3 refuses a page path from a %s thread that is not Ahrena Auto",
    (runtimeMode) => {
      expect(mayExportFromPath({ runtimeMode, agentSelection: null })).toBe(false);
      expect(mayExportFromPath({ runtimeMode, agentSelection: undefined })).toBe(false);
      expect(mayExportFromPath({ runtimeMode, agentSelection: { id: "ahrena-engineer" } })).toBe(
        false,
      );
    },
  );

  it("#501/AC-1 allows a page path from a full-access thread, as html_render does", () => {
    expect(mayExportFromPath({ runtimeMode: "full-access", agentSelection: null })).toBe(true);
  });

  it.each(MODES)(
    "#501/AC-1 allows a page path from an Ahrena Auto thread in %s mode, whose turns the guard judges",
    (runtimeMode) => {
      expect(mayExportFromPath({ runtimeMode, agentSelection: { id: AHRENA_AUTO_ID } })).toBe(true);
    },
  );

  it("#501/AC-3 refuses a caller that is no thread", () => {
    expect(mayExportFromPath(undefined)).toBe(false);
  });
});
