import type {
  DesktopVpnConnection,
  DesktopVpnHelperStatus,
  DesktopVpnImportRefusal,
  DesktopVpnProblem,
  DesktopVpnReason,
} from "@t3tools/contracts";
import type * as Fiber from "effect/Fiber";
import type { VpnStoredDocument } from "./VpnProfileStore.ts";

/** The running session: at most one, because the helper runs one engine at a time. */
export interface VpnSessionRecord {
  readonly profileId: string;
  /** Found already running, not started by `connect` in this run: it is never given a secret. */
  readonly reattached: boolean;
  /** Tunnel addresses before the engine started, so the new one can be told apart. */
  readonly before: ReadonlySet<string>;
  /** A prompt that was answered; reset when the helper stops asking. */
  promptAnswered: boolean;
  /** A browser sign-in was started since the tunnel was last up: one per attempt, so a second challenge is a refusal. */
  signedIn: boolean;
  /** The browser sign-in of a federated profile, while it runs. */
  browser: Fiber.Fiber<void> | null;
  /** The link was up and has not been told to stop: whatever ends the session now is a drop. */
  wasUp: boolean;
  /** When the link that was up dropped; kept through prompts and answers until it is up again. */
  droppedAt: string | null;
}

/** The automatic reconnect of a profile whose link dropped, from the drop until it is up again or given up. */
export interface VpnReconnect {
  readonly profileId: string;
  /** The attempt waiting or running: 1 for the first. */
  readonly attempt: number;
  /** When the link dropped; the profile reads reconnecting since then. */
  readonly since: string;
  /** The reason code of the failure that led to this attempt. */
  readonly reason: DesktopVpnReason;
  /** The wait before the attempt, until the attempt starts. */
  wait: Fiber.Fiber<void> | null;
}

/** What the module remembers between calls. Nothing here is a secret: those stay in the store. */
export interface VpnMemory {
  document: VpnStoredDocument | null;
  storageFailed: boolean;
  readonly connections: Map<string, DesktopVpnConnection>;
  session: VpnSessionRecord | null;
  reconnect: VpnReconnect | null;
  /**
   * The profile whose engine this app started, or whose `start` reply it lost so the engine may or may
   * not have started, and could not be told to stop, so it may still run.
   * Cleared only when a stop gets `ok` or `not_running` from the helper. A refused `start` marks nothing.
   */
  engineMayRun: string | null;
  /** A live engine found after a restart with no profile to show it on: any Connect or Disconnect stops it. */
  strayEngine: boolean;
  helper: DesktopVpnHelperStatus;
  /** The version the running helper last named, if it named one. */
  helperVersion: string | null;
  /** Whether the helper's version was checked in this run, or waits for the tunnel to end. */
  helperRenewal: "unchecked" | "checked" | "waiting";
  importRefusal: DesktopVpnImportRefusal | null;
  problem: DesktopVpnProblem | null;
  polling: boolean;
}

export const makeMemory = (): VpnMemory => ({
  document: null,
  storageFailed: false,
  connections: new Map(),
  session: null,
  reconnect: null,
  engineMayRun: null,
  strayEngine: false,
  helper: "unknown",
  helperVersion: null,
  helperRenewal: "unchecked",
  importRefusal: null,
  problem: null,
  polling: false,
});
