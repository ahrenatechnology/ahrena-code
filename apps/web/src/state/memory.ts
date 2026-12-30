import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { Cause, Option } from "effect";
import { memoryEmbeddingModelBusy } from "@t3tools/client-runtime/memory-embedding-model";
import {
  createEnvironmentRpcCommand,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type ProjectId,
  type OwnedMemoryEmbeddingModelStatus,
  type OwnedMemoryRequest,
  type OwnedMemoryResult,
} from "@t3tools/contracts";
import { useEnvironmentSessionId } from "./session";
import { useContext, useEffect, useState } from "react";
import { connectionAtomRuntime } from "../connection/runtime";
import { useProjects } from "./entities";
import { useEnvironments, useEnvironment } from "./environments";
import { useAtomCommand } from "./use-atom-command";
import { useStableCallback } from "../hooks/useStableCallback";

type EmbeddingModelOperation =
  | "embedding-model:read"
  | "embedding-model:install"
  | "embedding-model:cancel"
  | "embedding-model:remove";
type MemoryOperation = OwnedMemoryRequest["action"]["kind"] | EmbeddingModelOperation;
type MemoryFailure = "timeout" | "exception" | "command" | "unavailable";

export function reportMemoryFailure(operation: MemoryOperation, category: MemoryFailure): void {
  console.warn({ operation, category });
}

function failureCategory(cause: Cause.Cause<unknown>): MemoryFailure {
  if (Option.exists(Cause.findErrorOption(cause), Cause.isTimeoutError)) return "timeout";
  return Cause.hasDies(cause) ? "exception" : "command";
}

export function memoryCommandValue(
  operation: MemoryOperation,
  result: AtomCommandResult<OwnedMemoryResult, unknown>,
  signal?: AbortSignal,
): OwnedMemoryResult | null {
  // The deadline owns the diagnostic for an aborted command.
  if (result._tag === "Success") {
    if (result.value.status === "unavailable" && !signal?.aborted)
      reportMemoryFailure(operation, "unavailable");
    return result.value;
  }
  if (!signal?.aborted) reportMemoryFailure(operation, failureCategory(result.cause));
  return null;
}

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
      try {
        const result = await run(
          {
            environmentId,
            input: { scope: { kind: "project", projectId: id }, action },
          },
          signal ? { signal } : undefined,
        );
        if (!registry.get(permission)) return { status: "denied" };
        return memoryCommandValue(action.kind, result, signal);
      } catch {
        if (!signal?.aborted) reportMemoryFailure(action.kind, "exception");
        return null;
      }
    },
  );
  return { allowed, session, request, connected: environment?.connection.phase === "connected" };
}

export const readMemoryPreferences = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "memory:preferences:read",
  tag: WS_METHODS.serverGetOwnedMemoryPreferences,
});
export const writeMemoryPreferences = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "memory:preferences:write",
  tag: WS_METHODS.serverSetOwnedMemoryPreferences,
});
export const readMemoryEmbeddingModel = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "memory:embedding-model:read",
  tag: WS_METHODS.serverGetOwnedMemoryEmbeddingModel,
});
export const installMemoryEmbeddingModel = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "memory:embedding-model:install",
  tag: WS_METHODS.serverInstallOwnedMemoryEmbeddingModel,
});
export const cancelMemoryEmbeddingModelInstall = createEnvironmentRpcCommand(
  connectionAtomRuntime,
  {
    label: "memory:embedding-model:cancel",
    tag: WS_METHODS.serverCancelOwnedMemoryEmbeddingModelInstall,
  },
);
export const removeMemoryEmbeddingModel = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "memory:embedding-model:remove",
  tag: WS_METHODS.serverRemoveOwnedMemoryEmbeddingModel,
});

type EmbeddingModelResult = AtomCommandResult<OwnedMemoryEmbeddingModelStatus, unknown>;
const silent = { reportFailure: false, reportDefect: false };
const EMBEDDING_MODEL_POLL_MS = 1_000;
const EMBEDDING_MODEL_READ_TIMEOUT_MS = 10_000;

function embeddingModelValue(
  operation: EmbeddingModelOperation,
  result: EmbeddingModelResult,
  signal?: AbortSignal,
): OwnedMemoryEmbeddingModelStatus | null {
  if (result._tag === "Success") return result.value;
  if (!signal?.aborted) reportMemoryFailure(operation, failureCategory(result.cause));
  return null;
}

function useEmbeddingModelStatus(environmentId: EnvironmentId, installRequested: boolean) {
  const read = useAtomCommand(readMemoryEmbeddingModel, silent);
  const [status, setStatus] = useState<OwnedMemoryEmbeddingModelStatus | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const refresh = useStableCallback(async (target: EnvironmentId, signal: AbortSignal) => {
    const deadline = AbortSignal.any([
      signal,
      AbortSignal.timeout(EMBEDDING_MODEL_READ_TIMEOUT_MS),
    ]);
    const result = await read({ environmentId: target, input: {} }, { signal: deadline });
    if (signal.aborted) return;
    const value = embeddingModelValue("embedding-model:read", result, deadline);
    if (value) setStatus(value);
    setUnreachable(value === null);
  });
  const polling = installRequested || (status !== null && memoryEmbeddingModelBusy(status));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the environment's model, and polls it while an install reports progress
  useEffect(() => {
    let timer: number | undefined;
    const controller = new AbortController();
    const load = async () => {
      await refresh(environmentId, controller.signal);
      if (polling && !controller.signal.aborted)
        timer = window.setTimeout(() => void load(), EMBEDDING_MODEL_POLL_MS);
    };
    void load();
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [refresh, environmentId, polling]);
  const retry = () => void refresh(environmentId, new AbortController().signal);
  return { status, setStatus, unreachable, retry };
}

/** The environment's local embedding model, read and changed only through its RPC methods. */
export function useMemoryEmbeddingModel(environmentId: EnvironmentId) {
  const canInstall = useAtomValue(installMemoryEmbeddingModel.permissionAtom(environmentId));
  const canCancel = useAtomValue(cancelMemoryEmbeddingModelInstall.permissionAtom(environmentId));
  const canRemove = useAtomValue(removeMemoryEmbeddingModel.permissionAtom(environmentId));
  const install = useAtomCommand(installMemoryEmbeddingModel, silent);
  const cancel = useAtomCommand(cancelMemoryEmbeddingModelInstall, silent);
  const remove = useAtomCommand(removeMemoryEmbeddingModel, silent);
  const [installRequested, requestInstall] = useState(false);
  const [acting, act] = useState(false);
  const [actionFailed, failAction] = useState(false);
  const model = useEmbeddingModelStatus(environmentId, installRequested);
  const settle = (operation: EmbeddingModelOperation, result: EmbeddingModelResult) => {
    const value = embeddingModelValue(operation, result);
    if (value) model.setStatus(value);
    failAction(value === null);
  };
  const startInstall = async () => {
    requestInstall(true);
    failAction(false);
    settle("embedding-model:install", await install({ environmentId, input: {} }));
    requestInstall(false);
  };
  const runAction = async (operation: "embedding-model:cancel" | "embedding-model:remove") => {
    act(true);
    failAction(false);
    const command = operation === "embedding-model:cancel" ? cancel : remove;
    settle(operation, await command({ environmentId, input: {} }));
    act(false);
  };
  return {
    status: model.status,
    unreachable: model.unreachable,
    actionFailed,
    installing: installRequested,
    acting,
    canInstall,
    canCancel,
    canRemove,
    install: () => void startInstall(),
    cancel: () => void runAction("embedding-model:cancel"),
    remove: () => void runAction("embedding-model:remove"),
    retry: model.retry,
  };
}
export type MemoryEmbeddingModel = ReturnType<typeof useMemoryEmbeddingModel>;
