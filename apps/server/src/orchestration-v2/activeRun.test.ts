import type { OrchestrationV2Run } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { latestActiveRun } from "./activeRun.ts";

const run = (ordinal: number, status: OrchestrationV2Run["status"]) =>
  ({ ordinal, status }) as OrchestrationV2Run;

describe("latestActiveRun", () => {
  it("takes the newest run at work and skips a finished one", () => {
    const active = run(2, "waiting");
    expect(latestActiveRun({ runs: [run(1, "running"), active, run(3, "completed")] })).toBe(
      active,
    );
  });

  it("finds none once every run has ended", () => {
    expect(latestActiveRun({ runs: [run(1, "completed")] })).toBeUndefined();
  });
});
