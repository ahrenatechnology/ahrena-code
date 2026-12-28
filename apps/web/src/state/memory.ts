import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type ProjectId,
  type OwnedMemoryRequest,
  type OwnedMemoryResult,
} from "@t3tools/contracts";
import { useEnvironmentSessionId } from "./session";
import { useContext } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import { useProjects } from "./entities";
import { useEnvironments, useEnvironment } from "./environments";
import { useAtomCommand } from "./use-atom-command";
import { useStableCallback } from "../hooks/useStableCallback";

const manage = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "memory:manage",
  tag: WS_METHODS.serverManageOwnedMemory,
});
export type MemoryScope = { environmentId: EnvironmentId; id: ProjectId };
export function useMemoryProjects() {
  const projects = useProjects();
  const { environments } = useEnvironments();
  return projects.flatMap(({ environmentId, id, title }) => {
    const env = environments.find((e) => e.environmentId === environmentId);
    return env ? [{ environmentId, id, title, label: env.label }] : [];
  });
}
export function useMemory(scope: MemoryScope) {
  const { environmentId, id } = scope;
  const session = useEnvironmentSessionId(environmentId);
  const registry = useContext(RegistryContext);
  const permission = manage.permissionAtom(environmentId);
  const allowed = useAtomValue(permission);
  const environment = useEnvironment(environmentId);
  const run = useAtomCommand(manage, { reportFailure: false, reportDefect: false });
  const request = useStableCallback(
    async (
      action: OwnedMemoryRequest["action"],
      signal?: AbortSignal,
    ): Promise<OwnedMemoryResult | null> => {
      if (!registry.get(permission)) return { status: "denied" };
      const result = await run(
        {
          environmentId,
          input: { scope: { kind: "project", projectId: id }, action },
        },
        signal ? { signal } : undefined,
      );
      if (!registry.get(permission)) return { status: "denied" };
      return result._tag === "Success" ? result.value : null;
    },
  );
  return { allowed, session, request, connected: environment?.connection.phase === "connected" };
}
