import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { contextWindowDetail } from "../../state/contextWindowDetail";
import { useAtomCommand } from "../../state/use-atom-command";
import type { LoadContextItems } from "./ThreadDetailsContext";
import { contextItemCategoryId, contextItemOf } from "./ThreadDetailsContext.logic";

/** Asks the server for one category's items, on the call of the person expanding it. */
export function useLoadContextItems(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): LoadContextItems {
  const request = useAtomCommand(contextWindowDetail, {
    reportFailure: false,
    reportDefect: false,
  });
  return async (name) => {
    const category = contextItemCategoryId(name);
    if (category === null) return [];
    const result = await request({ environmentId, input: { threadId, category } });
    if (result._tag !== "Success") throw new Error("The context window detail request failed");
    return result.value.items.map(contextItemOf);
  };
}
