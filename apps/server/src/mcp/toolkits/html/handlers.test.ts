import { AHRENA_AUTO_ID, MessageId, NodeId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { mayExportFromPath, previewNetworkFor } from "./handlers.ts";

const SUPERVISED = ["approval-required", "auto-accept-edits", "auto"] as const;

const auto = { agentSelection: { id: AHRENA_AUTO_ID } };
const runDecided = (action: "answer" | "consult" | "blocked" | "continue" | "delegate") => ({
  userMessageId: MessageId.make("message-1"),
  autoSpecialistInteraction: {
    taskId: NodeId.make("task"),
    kind: "status" as const,
    runtimeDecision: {
      requestId: MessageId.make("message-1"),
      action,
      context: "Runtime decision.",
    },
  },
});

describe("mayExportFromPath", () => {
  // Claude pre-approves every Ahrena Code tool outside a read-only sandbox, which no Claude thread has,
  // so no prompt stands between a supervised thread and the server reading a page for it.
  it.each(SUPERVISED)(
    "#501/AC-3 refuses a page path from a %s thread that is not Ahrena Auto",
    (runtimeMode) => {
      const run = runDecided("answer");
      for (const agentSelection of [null, undefined, { id: "ahrena-engineer" }]) {
        expect(
          mayExportFromPath({ caller: { runtimeMode, agentSelection }, run, userFiles: true }),
        ).toBe(false);
      }
    },
  );

  it("#501/AC-1 allows a page path from a full-access thread, as html_render does", () => {
    expect(
      mayExportFromPath({
        caller: { runtimeMode: "full-access", agentSelection: null },
        run: undefined,
        userFiles: true,
      }),
    ).toBe(true);
  });

  it.each(SUPERVISED)(
    "#501/AC-1 allows a page path from an Ahrena Auto thread in %s mode on a run the guard judges",
    (runtimeMode) => {
      const caller = { runtimeMode, ...auto };
      expect(mayExportFromPath({ caller, run: runDecided("answer"), userFiles: true })).toBe(true);
      for (const action of ["consult", "blocked"] as const) {
        expect(mayExportFromPath({ caller, run: runDecided(action), userFiles: true })).toBe(true);
      }
    },
  );

  it.each(SUPERVISED)(
    "#501/AC-3 refuses a page path from an Ahrena Auto thread in %s mode on a run no guard judges",
    (runtimeMode) => {
      const caller = { runtimeMode, ...auto };
      for (const action of ["delegate", "continue"] as const) {
        expect(mayExportFromPath({ caller, run: runDecided(action), userFiles: true })).toBe(false);
      }
      // Consult and blocked turns carry the guard only where the driver is offered user files.
      for (const action of ["consult", "blocked"] as const) {
        expect(mayExportFromPath({ caller, run: runDecided(action), userFiles: false })).toBe(
          false,
        );
      }
      // The decision belongs to another request, or none was recorded, or the run cannot be read.
      const other = { ...runDecided("answer"), userMessageId: MessageId.make("message-2") };
      expect(mayExportFromPath({ caller, run: other, userFiles: true })).toBe(false);
      expect(
        mayExportFromPath({
          caller,
          run: { userMessageId: MessageId.make("message-1") },
          userFiles: true,
        }),
      ).toBe(false);
      expect(mayExportFromPath({ caller, run: undefined, userFiles: true })).toBe(false);
    },
  );

  it("#501/AC-3 refuses a caller that is no thread", () => {
    expect(mayExportFromPath({ caller: undefined, run: undefined, userFiles: true })).toBe(false);
  });
});

describe("previewNetworkFor", () => {
  it("#536/AC-1 cuts the preview's network for an approval-required thread only", () => {
    expect(previewNetworkFor("approval-required")).toBe("none");
    for (const runtimeMode of ["full-access", "auto-accept-edits", "auto"] as const) {
      expect(previewNetworkFor(runtimeMode), runtimeMode).toBe("public");
    }
  });
});
