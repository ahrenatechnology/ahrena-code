import { createShellEnvironmentAtoms } from "@ahrena/client-runtime/state/shell";

import { connectionAtomRuntime } from "../connection/runtime.ts";

export const shellEnvironment = createShellEnvironmentAtoms(connectionAtomRuntime);
