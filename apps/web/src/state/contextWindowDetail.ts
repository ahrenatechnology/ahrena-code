import { CONTEXT_WINDOW_WS_METHODS } from "@t3tools/contracts";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";

export const contextWindowDetail = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:context-window:detail",
  tag: CONTEXT_WINDOW_WS_METHODS.detail,
});
