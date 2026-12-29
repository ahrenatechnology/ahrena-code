import type { CodeScanningAlert } from "@t3tools/contracts";
import type { ProviderCodeScanningAlertsPage } from "@t3tools/source-control-core/server/PullRequestProvider";
import * as Effect from "effect/Effect";

/** Where a page starts: a host page and how many of its matching alerts came before. */
export interface CodeScanningAlertsPosition {
  readonly page: number;
  readonly skip: number;
}

/**
 * Up to `maxAlerts` from `start`, reading at most `maxPages` host pages. The host cannot filter by
 * rule, so `rule` (a case-insensitive substring of the rule id) is applied here. `next` is null
 * once the host has no more.
 */
export const readCodeScanningAlertsPage = Effect.fn("CodeScanningAlerts.readPage")(function* <
  E,
  R,
>(input: {
  readonly start: CodeScanningAlertsPosition;
  readonly rule?: string | undefined;
  readonly maxAlerts: number;
  readonly maxPages: number;
  readonly read: (page: number) => Effect.Effect<ProviderCodeScanningAlertsPage, E, R>;
}) {
  const rule = input.rule?.toLowerCase();
  const alerts: Array<CodeScanningAlert> = [];
  let { page, skip } = input.start;
  for (let pages = 0; pages < input.maxPages; pages += 1) {
    const read = yield* input.read(page);
    const rest = read.alerts
      .filter((alert) => rule === undefined || alert.ruleId.toLowerCase().includes(rule))
      .slice(skip);
    const room = input.maxAlerts - alerts.length;
    if (rest.length > room) {
      alerts.push(...rest.slice(0, room));
      const next: CodeScanningAlertsPosition = { page, skip: skip + room };
      return { alerts, next };
    }
    alerts.push(...rest);
    if (read.nextPage === null) return { alerts, next: null };
    page = read.nextPage;
    skip = 0;
    if (alerts.length === input.maxAlerts) break;
  }
  const next: CodeScanningAlertsPosition = { page, skip };
  return { alerts, next };
});
