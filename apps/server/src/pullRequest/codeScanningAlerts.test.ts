import { expect, it } from "@effect/vitest";
import type { CodeScanningAlert } from "@t3tools/contracts";
import type { ProviderCodeScanningAlertsPage } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Effect from "effect/Effect";

import { readCodeScanningAlertsPage } from "./codeScanningAlerts.ts";

const alert = (number: number, ruleId = "js/sql-injection"): CodeScanningAlert => ({
  number,
  ruleId,
  ruleDescription: null,
  toolName: "CodeQL",
  severity: "high",
  state: "open",
  location: { path: "src/a.ts", startLine: number, endLine: number },
  ref: "refs/heads/main",
  commitSha: "a".repeat(40),
  createdAt: "2026-12-01T00:00:00Z",
  fixedAt: null,
  dismissedAt: null,
  dismissedReason: null,
  dismissedComment: null,
  url: `https://github.com/acme/web/security/code-scanning/${number}`,
});

const host = (pages: ReadonlyArray<ReadonlyArray<CodeScanningAlert>>) => {
  const reads: Array<number> = [];
  const read = (page: number) => {
    reads.push(page);
    return Effect.succeed<ProviderCodeScanningAlertsPage>({
      alerts: pages[page - 1] ?? [],
      nextPage: page < pages.length ? page + 1 : null,
    });
  };
  return { reads, read };
};

it.effect("#952/AC-1 #952/AC-5 keeps the rule filter across host pages", () =>
  Effect.gen(function* () {
    const { read } = host([
      [alert(1), alert(2, "js/xss"), alert(3)],
      [alert(4, "js/xss"), alert(5)],
    ]);

    const page = yield* readCodeScanningAlertsPage({
      start: { page: 1, skip: 0 },
      rule: "XSS",
      maxAlerts: 10,
      maxPages: 5,
      read,
    });

    expect(page.alerts.map((found) => found.number)).toEqual([2, 4]);
    expect(page.next).toBeNull();
  }),
);

it.effect("#952/AC-1 #952/AC-5 stops at the cap and resumes where it stopped", () =>
  Effect.gen(function* () {
    const { read, reads } = host([[alert(1), alert(2), alert(3)], [alert(4)]]);

    const first = yield* readCodeScanningAlertsPage({
      start: { page: 1, skip: 0 },
      maxAlerts: 2,
      maxPages: 5,
      read,
    });
    expect(first.alerts.map((found) => found.number)).toEqual([1, 2]);
    expect(first.next).toEqual({ page: 1, skip: 2 });

    const second = yield* readCodeScanningAlertsPage({
      start: first.next!,
      maxAlerts: 2,
      maxPages: 5,
      read,
    });
    expect(second.alerts.map((found) => found.number)).toEqual([3, 4]);
    expect(second.next).toBeNull();
    expect(reads).toEqual([1, 1, 2]);
  }),
);

it.effect("#952/AC-5 reads no more host pages than its bound", () =>
  Effect.gen(function* () {
    const { read, reads } = host([[alert(1, "other")], [alert(2, "other")], [alert(3)]]);

    const page = yield* readCodeScanningAlertsPage({
      start: { page: 1, skip: 0 },
      rule: "sql",
      maxAlerts: 10,
      maxPages: 2,
      read,
    });

    expect(page.alerts).toEqual([]);
    expect(page.next).toEqual({ page: 3, skip: 0 });
    expect(reads).toEqual([1, 2]);
  }),
);

it.effect("#952/AC-5 answers an empty repository with no alerts and no cursor", () =>
  Effect.gen(function* () {
    const { read } = host([]);

    const page = yield* readCodeScanningAlertsPage({
      start: { page: 1, skip: 0 },
      maxAlerts: 10,
      maxPages: 5,
      read,
    });

    expect(page).toEqual({ alerts: [], next: null });
  }),
);
