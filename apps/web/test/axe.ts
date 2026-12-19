import axe from "axe-core";

/** One violation a test has left for a follow-up, scoped to a rule and to the elements it matches. */
export interface AxeAllowance {
  readonly rule: string;
  readonly selector: string;
}

const MAX_SETTLE_PASSES = 5;

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/**
 * Waits for finite animations (a dialog's entry transition) to end: axe reads contrast mid-fade.
 * Infinite ones, such as a spinner, are skipped so the wait cannot hang.
 */
async function settleAnimations(): Promise<void> {
  for (let pass = 0; pass < MAX_SETTLE_PASSES; pass += 1) {
    const finite = document
      .getAnimations()
      .filter(
        (animation) =>
          animation.playState === "running" &&
          Number.isFinite(
            animation.effect?.getComputedTiming().endTime ?? Number.POSITIVE_INFINITY,
          ),
      );
    if (finite.length === 0) return;
    // A cancelled animation rejects `finished`; either way it is no longer in flight.
    await Promise.allSettled(finite.map((animation) => animation.finished));
  }
}

/**
 * Runs axe over `root` and returns one line per failing element: rule id, impact and selector.
 * Never the element's markup or text. Assert it equals `[]`.
 * Settles running animations first, so the audit sees the final styles.
 * Runs only WCAG 2.x A and AA rules; best-practice rules such as region judge a whole page, not the mounted component.
 */
export async function auditAccessibility(
  root: Element,
  allowances: ReadonlyArray<AxeAllowance> = [],
): Promise<ReadonlyArray<string>> {
  await settleAnimations();
  const results = await axe.run(root, {
    runOnly: { type: "tag", values: WCAG_TAGS },
    elementRef: true,
  });
  return results.violations.flatMap((violation) =>
    violation.nodes
      .filter(
        (node) =>
          !allowances.some(
            (allowance) =>
              allowance.rule === violation.id &&
              (node.element?.matches(allowance.selector) ?? false),
          ),
      )
      .map(
        (node) => `${violation.id} (${violation.impact ?? "unknown"}): ${node.target.join(" ")}`,
      ),
  );
}
