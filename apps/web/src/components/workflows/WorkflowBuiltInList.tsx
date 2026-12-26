import type { WorkflowBuiltInDefinition } from "@t3tools/contracts";
import { msg, T, useMessages, type Msg } from "gt-react";
import { WorkflowIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "../ui/badge";
import { startFormOf } from "./workflowBuiltIn.logic";

const DESCRIPTIONS = new Map<string, string | Msg>([
  ["build-frontend", msg`Builds a frontend feature in layers, one pull request each.`],
  ["build-backend", msg`Builds a backend capability in layers, one pull request each.`],
  ["build-data", msg`Builds a data product in layers, one pull request each.`],
  ["develop-issue", msg`Takes an issue or a request through plan, build, review and merge.`],
  ["review-change", msg`Reviews a pull request, fixes what it finds and publishes the verdict.`],
]);

/** Display names the client translates; any other built-in shows the server's label. */
const NAMES = new Map<string, string | Msg>([
  ["build-frontend", msg`Build frontend`],
  ["build-backend", msg`Build backend`],
  ["build-data", msg`Build data`],
  ["develop-issue", msg`Develop issue`],
  ["review-change", msg`Review change`],
]);

/** The workflows that ship with the server, above the files of one's own. */
export function WorkflowBuiltInList({
  builtIns,
  onOpen,
}: {
  readonly builtIns: ReadonlyArray<WorkflowBuiltInDefinition>;
  readonly onOpen: (name: string) => void;
}): ReactNode {
  const m = useMessages();
  if (builtIns.length === 0) return null;
  return (
    <ul className="divide-y rounded-lg border">
      {builtIns.map((builtIn) => {
        const key = startFormOf(builtIn.name) ?? builtIn.name;
        const displayName = NAMES.get(key);
        const description = DESCRIPTIONS.get(key);
        return (
          <li key={builtIn.name}>
            <button
              type="button"
              className="flex w-full items-center gap-3 px-3 py-2.5 text-start hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={() => onOpen(builtIn.name)}
            >
              <WorkflowIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">
                  {displayName === undefined ? (builtIn.label ?? builtIn.name) : m(displayName)}
                </span>
                {description === undefined ? null : (
                  <span className="block truncate text-xs text-muted-foreground">
                    {m(description)}
                  </span>
                )}
              </span>
              <Badge variant="outline" size="sm">
                <T context="a workflow that ships with the server">Built-in</T>
              </Badge>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
