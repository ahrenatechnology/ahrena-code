import { ContextWindowDetailError, type EnvironmentId, type ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { contextWindowDetail } from "../../state/contextWindowDetail";
import { useAtomCommand } from "../../state/use-atom-command";
import type { LoadContextItems } from "./ThreadDetailsContext";
import {
  ContextItemsLoadError,
  contextItemCategoryId,
  contextItemOf,
  type ContextItemsFailure,
} from "./ThreadDetailsContext.logic";

const isDetailError = Schema.is(ContextWindowDetailError);

/** What a failed request tells the block: a server answer by its reason, anything else as retryable. */
function failureOf(cause: unknown): ContextItemsFailure {
  const error = Cause.isCause(cause)
    ? Option.getOrUndefined(Cause.findErrorOption(cause))
    : undefined;
  if (!isDetailError(error)) return "failed";
  return error.reason === "unavailable" ? "failed" : error.reason;
}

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
    if (result._tag !== "Success")
      throw new ContextItemsLoadError({ reason: failureOf(result.cause) });
    return result.value.items.map(contextItemOf);
  };
}
