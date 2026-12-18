/// <reference lib="dom" />
import type { Browser } from "@e2e-dev/web";
import axe from "axe-core";

/** One violation a scenario has left for a follow-up, scoped to a rule and to the elements it matches. */
export interface AxeAllowance {
  readonly rule: string;
  readonly selector: string;
}

declare global {
  interface Window {
    axe: typeof axe;
  }
}

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

/**
 * Injects axe into the page and runs it over the elements `context` matches. Returns one line
 * per failing element: rule id, impact and selector, never its markup or text.
 * Runs only WCAG 2.x A and AA rules; best-practice rules such as region judge a whole page, not the mounted component.
 */
export async function auditAccessibility(
  browser: Browser,
  context: string,
  allowances: ReadonlyArray<AxeAllowance> = [],
): Promise<ReadonlyArray<string>> {
  await browser.evaluate(`(() => { ${axe.source} })()`);
  return await browser.evaluate(
    async ({ context, allowances, tags }) => {
      const results = await window.axe.run(context, {
        runOnly: { type: "tag", values: tags },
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
            (node) =>
              `${violation.id} (${violation.impact ?? "unknown"}): ${node.target.join(" ")}`,
          ),
      );
    },
    {
      context,
      allowances: allowances.map(({ rule, selector }) => ({ rule, selector })),
      tags: WCAG_TAGS,
    },
  );
}
