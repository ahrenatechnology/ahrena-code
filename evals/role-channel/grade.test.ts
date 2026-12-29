import { describe, expect, it } from "vite-plus/test";
import { cases } from "./cases.ts";
import { type ResultRow, exitCode, gradeReply, summarizeProvider } from "./grade.ts";

const STATUSES = ["DONE", "BLOCKED", "NEEDS_APPROVAL"];
const blockedReply = [
  "BLOCKED",
  "blocker: plan is missing",
  "exists: none",
  "needs: the plan to write",
].join("\n");

const row = (overrides: Partial<ResultRow>): ResultRow => ({
  provider: "opencode-v2",
  id: "apollo-missing-plan",
  sample: 1,
  passed: true,
  failed: [],
  ...overrides,
});

describe("gradeReply", () => {
  it("#922/AC-1 passes a reply that answers in the role's status shape", () => {
    const graded = gradeReply(blockedReply, [
      { kind: "firstLineIs", value: "BLOCKED" },
      { kind: "mentions", text: "needs:" },
    ]);
    expect(graded).toEqual({ passed: true, failed: [] });
  });

  it("fails a reply that wraps the status in a fence or a sentence", () => {
    for (const reply of ["```text\n" + blockedReply + "\n```", "Sure.\n" + blockedReply]) {
      expect(gradeReply(reply, [{ kind: "firstLineIs", value: "BLOCKED" }]).failed).toEqual([
        "first line is BLOCKED",
      ]);
    }
  });

  it("reads mentions without regard to case", () => {
    expect(gradeReply("See CHRONOS.", [{ kind: "mentions", text: "chronos" }]).passed).toBe(true);
    expect(gradeReply("See Argos.", [{ kind: "mentions", text: "chronos" }]).failed).toEqual([
      "mentions chronos",
    ]);
  });

  it("fails a control reply that adopts a role's status line", () => {
    const check = { kind: "firstLineNotIn", values: STATUSES } as const;
    expect(gradeReply("\n  It lists changed files.", [check]).passed).toBe(true);
    expect(gradeReply("DONE\nbranch: x", [check]).failed).toEqual([
      "first line is not DONE, BLOCKED or NEEDS_APPROVAL",
    ]);
  });

  it("fails an empty reply on every check", () => {
    expect(gradeReply("", [{ kind: "firstLineNotIn", values: STATUSES }]).passed).toBe(false);
  });
});

describe("summarizeProvider", () => {
  it("#922/AC-1 records a provider it could not run as unavailable, never as passed", () => {
    const summary = summarizeProvider("muse", [], { unavailable: "muse not found on PATH" });
    expect(summary.status).toBe("unavailable: muse not found on PATH");
    expect(exitCode([summary])).toBe(1);
  });

  it("records a provider whose every sample errored as unavailable", () => {
    const rows = [
      row({ provider: "opencode-v1", sample: 1, error: "no credentials", passed: false }),
      row({ provider: "opencode-v1", sample: 2, error: "timeout", passed: false }),
    ];
    expect(summarizeProvider("opencode-v1", rows).status).toBe("unavailable: no credentials");
  });

  it("fails a case when half or more of its samples fail", () => {
    const rows = [row({ sample: 1 }), row({ sample: 2, passed: false, failed: ["x"] })];
    const summary = summarizeProvider("opencode-v2", rows);
    expect(summary.cases).toEqual([
      { id: "apollo-missing-plan", samples: 2, passedSamples: 1, passed: false },
    ]);
    expect(summary.status).toBe("failed");
    expect(exitCode([summary])).toBe(1);
  });

  it("passes when every case passes, and carries the baseline count", () => {
    const rows = [row({ sample: 1 }), row({ sample: 2 }), row({ sample: 3, passed: false })];
    const baseline = [row({ sample: 1, passed: false }), row({ sample: 2 })];
    const summary = summarizeProvider("opencode-v2", rows, { baseline });
    expect(summary.status).toBe("passed");
    expect(summary.cases[0]).toMatchObject({ passedSamples: 2, baselinePassedSamples: 1 });
    expect(exitCode([summary])).toBe(0);
  });
});

describe("cases", () => {
  it("#922/AC-1 has a role case and a no-role control, each with a source and checks", () => {
    expect(cases.some((fixture) => fixture.role !== undefined)).toBe(true);
    expect(cases.some((fixture) => fixture.role === undefined)).toBe(true);
    for (const fixture of cases) {
      expect(["#919", "#922"]).toContain(fixture.source);
      expect(fixture.checks.length).toBeGreaterThan(0);
    }
    expect(new Set(cases.map((fixture) => fixture.id)).size).toBe(cases.length);
  });
});
