import { createMachineAwsEnvironmentAtoms } from "@t3tools/client-runtime/state/machine-aws";

import { connectionAtomRuntime } from "../connection/runtime";

export const machineAwsEnvironment = createMachineAwsEnvironmentAtoms(connectionAtomRuntime);
