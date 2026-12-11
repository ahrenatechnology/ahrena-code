import type { WorkflowDefinitionProblem } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { T, Var } from "gt-react";

import { cn } from "~/lib/utils";

/**
 * A titled list of lines the server found in a workflow file. `error` is the alert banner above a
 * file; `muted` is the same list as plain notes, for what is not an error.
 */
export function WorkflowProblemList({
  title,
  problems,
  tone = "error",
}: {
  readonly title: ReactNode;
  readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
  readonly tone?: "error" | "muted";
}): ReactNode {
  const error = tone === "error";
  return (
    <div
      {...(error ? { role: "alert" } : {})}
      className={cn(
        "text-xs",
        error ? "shrink-0 border-b bg-destructive/4 px-4 py-2" : "text-muted-foreground",
      )}
    >
      <p className={cn("font-medium", error && "text-destructive-foreground")}>{title}</p>
      <ul className="mt-1 max-h-32 space-y-1 overflow-auto text-muted-foreground">
        {problems.map((problem) => (
          <li key={`${problem.line}:${problem.message}`} className="whitespace-pre-wrap">
            {problem.line === undefined ? null : (
              <span className="font-mono text-foreground">
                <T>
                  Line <Var>{problem.line}</Var>:
                </T>{" "}
              </span>
            )}
            {problem.message}
          </li>
        ))}
      </ul>
    </div>
  );
}
