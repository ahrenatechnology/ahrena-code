import { assert } from "@effect/vitest";
import type { ProviderReplayTranscript } from "@t3tools/contracts";

import type { OrchestratorV2ScenarioResult } from "../../OrchestratorScenario.ts";
import { projectionFor } from "../shared.ts";
import { assertTurnInterruptOutput } from "../turn_interrupt/codex_output.ts";

export function assertKiroContextBreakdownOutput(
  result: OrchestratorV2ScenarioResult,
  transcript: ProviderReplayTranscript,
) {
  assertTurnInterruptOutput(result, transcript);
  const contextUsage = projectionFor(result, transcript.scenario).providerThreads[0]?.contextUsage;
  assert.equal(contextUsage?.usedTokens, 5_965);
  assert.deepEqual(contextUsage?.contextBreakdown, {
    coverage: "partial",
    categories: [
      { id: "context_files", kind: "used", tokens: 0, percent: 0 },
      { id: "tools", kind: "used", tokens: 5_481, percent: 0.5 },
      { id: "memory", kind: "used", tokens: 0, percent: 0 },
      { id: "responses", kind: "used", tokens: 0, percent: 0 },
      { id: "prompts", kind: "used", tokens: 484, percent: 0.4 },
      { id: "session_files", kind: "used", tokens: 0, percent: 0 },
    ],
  });
}
