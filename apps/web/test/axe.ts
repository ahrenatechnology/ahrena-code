import axe from "axe-core";

/** One violation a test has left for a follow-up, scoped to a rule and to the elements it matches. */
export interface AxeAllowance {
  readonly rule: string;
  readonly selector: string;
}

// WCAG A and AA only (#295): the rules a colour-contrast failure or a missing accessible name falls under.
// Best-practice rules such as `region` judge a whole page, not the component a test mounts.
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/**
 * Runs axe over `root` and returns one line per failing element: rule id, impact and selector.
 * Never the element's markup or text. Assert it equals `[]`.
 */
export async function auditAccessibility(
  root: Element,
  allowances: ReadonlyArray<AxeAllowance> = [],
): Promise<ReadonlyArray<string>> {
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
