import { EnvironmentId, RunId, RuntimeRequestId } from "@t3tools/contracts";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { v2Now, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import { presentThreadShell, type PendingSubagentRequest } from "./models.ts";
import { resolveThreadListStatus } from "./threadStatus.ts";

const environmentId = EnvironmentId.make("environment-status");

function present(
  overrides: Partial<OrchestrationV2ThreadShell> = {},
  pendingSubagentRequest: PendingSubagentRequest | null = null,
) {
  return presentThreadShell(
    environmentId,
    {
      ...v2ThreadShell,
      latestRunId: RunId.make("run-1"),
      latestRunCompletedAt: v2Now,
      status: "completed",
      ...overrides,
    },
    pendingSubagentRequest,
  );
}

const request = (kind: "user_input" | "command") => ({
  id: RuntimeRequestId.make(`request-${kind}`),
  kind,
  createdAt: v2Now,
});

describe("resolveThreadListStatus attention triggers", () => {
  it("#393/AC-4 keeps a pending approval as approval", () => {
    expect(resolveThreadListStatus(present({ pendingRuntimeRequest: request("command") }))).toBe(
      "approval",
    );
  });

  it("#393/AC-4 keeps a pending question tool call as input", () => {
    expect(resolveThreadListStatus(present({ pendingRuntimeRequest: request("user_input") }))).toBe(
      "input",
    );
  });

  it("#393/AC-4 keeps a subagent's pending request as approval or input", () => {
    expect(resolveThreadListStatus(present({}, "approval"))).toBe("approval");
    expect(resolveThreadListStatus(present({}, "user_input"))).toBe("input");
  });

  it("#393/AC-4 keeps pending guest messages as request", () => {
    expect(resolveThreadListStatus(present({ pendingGuestMessageCount: 2 }))).toBe("request");
  });

  it("#393/AC-4 leaves a completed thread with nothing pending as ready", () => {
    expect(resolveThreadListStatus(present())).toBe("ready");
  });
});

describe("resolveThreadListStatus for a final message that asks the user", () => {
  it("#393/AC-1 classifies a completed run whose final message asks as input", () => {
    expect(resolveThreadListStatus(present({ latestRunAsksUser: true }))).toBe("input");
  });

  it("#393/AC-2 leaves attention once a new run is active", () => {
    const answered = present({
      latestRunAsksUser: true,
      status: "running",
      activityRunStatus: "running",
      activeRunId: RunId.make("run-2"),
    });
    expect(resolveThreadListStatus(answered)).toBe("working");
  });

  it("#393/AC-2 leaves attention once the new run is queued", () => {
    const queued = present({ latestRunAsksUser: true, status: "queued" });
    expect(resolveThreadListStatus(queued)).not.toBe("input");
  });

  it.each(["failed", "interrupted", "cancelled"] as const)(
    "#393/AC-3 does not classify a %s run as input",
    (status) => {
      expect(resolveThreadListStatus(present({ latestRunAsksUser: true, status }))).not.toBe(
        "input",
      );
    },
  );

  it("#393/AC-3 does not classify a final message that does not ask", () => {
    expect(resolveThreadListStatus(present({ latestRunAsksUser: false }))).toBe("ready");
    expect(resolveThreadListStatus(present())).toBe("ready");
  });

  it("#393/AC-4 keeps an approval ahead of a question in the final message", () => {
    expect(
      resolveThreadListStatus(
        present({ latestRunAsksUser: true, pendingRuntimeRequest: request("command") }),
      ),
    ).toBe("approval");
  });
});
