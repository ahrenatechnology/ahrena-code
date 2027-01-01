import type {
  DesktopBridge,
  DesktopRemoteUpdateFailed,
  DesktopSshEnvironmentBootstrap,
  DesktopSshEnvironmentTarget,
  EnvironmentId,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

export type SshRemoteUpdateState =
  | { readonly status: "idle" }
  | { readonly status: "failed"; readonly report: DesktopRemoteUpdateFailed }
  | { readonly status: "retrying"; readonly report: DesktopRemoteUpdateFailed };

const IDLE: SshRemoteUpdateState = { status: "idle" };
const states = new Map<EnvironmentId, SshRemoteUpdateState>();
const listeners = new Set<() => void>();

function setState(environmentId: EnvironmentId, state: SshRemoteUpdateState) {
  if (state.status === "idle") states.delete(environmentId);
  else states.set(environmentId, state);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function report(
  environmentId: EnvironmentId,
  failure: DesktopRemoteUpdateFailed | null | undefined,
) {
  setState(environmentId, failure ? { status: "failed", report: failure } : IDLE);
}

/** Records what an SSH launch of the desktop says about the environment's remote update. */
export async function trackSshRemoteUpdate(
  bridge: DesktopBridge,
  environmentId: EnvironmentId,
  target: DesktopSshEnvironmentTarget,
  launch: Promise<DesktopSshEnvironmentBootstrap>,
): Promise<DesktopSshEnvironmentBootstrap> {
  try {
    const bootstrap = await launch;
    report(environmentId, bootstrap.remoteUpdate);
    return bootstrap;
  } catch (cause) {
    // A server that did not come back leaves the report with the desktop, not on a bootstrap.
    report(
      environmentId,
      await bridge.getSshEnvironmentRemoteUpdateFailure(target).catch(() => null),
    );
    throw cause;
  }
}

/** Runs the SSH launch again, which retries the update; the outcome replaces the report. */
export async function retrySshRemoteUpdate(
  bridge: DesktopBridge,
  environmentId: EnvironmentId,
  target: DesktopSshEnvironmentTarget,
): Promise<void> {
  const current = states.get(environmentId);
  if (current?.status !== "failed") return;
  setState(environmentId, { status: "retrying", report: current.report });
  await trackSshRemoteUpdate(
    bridge,
    environmentId,
    target,
    bridge.ensureSshEnvironment(target, { issuePairingToken: false }),
  ).catch(() => undefined);
}

/** Forgets the environment's failed update: the person dismissed it, or the environment was removed. */
export function discardSshRemoteUpdate(environmentId: EnvironmentId): void {
  if (states.has(environmentId)) setState(environmentId, IDLE);
}

export function useSshRemoteUpdate(environmentId: EnvironmentId): SshRemoteUpdateState {
  return useSyncExternalStore(subscribe, () => states.get(environmentId) ?? IDLE);
}
