import type {
  DesktopAwsFlow,
  DesktopAwsImportableSession,
  DesktopAwsProblem,
  DesktopAwsSessionEntry,
  DesktopAwsState,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import type { AwsFlowView } from "./AwsSignInSteps.ts";
import type { AwsSessionRecord } from "./AwsSsoStore.ts";

export interface AwsProjectionInput {
  readonly records: ReadonlyArray<AwsSessionRecord>;
  readonly view: AwsFlowView | null;
  readonly problems: ReadonlyMap<string, DesktopAwsProblem>;
  readonly storageFailed: boolean;
  /** Whether an operation is running right now. */
  readonly operating: boolean;
  readonly importable: ReadonlyArray<DesktopAwsImportableSession>;
  /** Sessions whose selected role has credentials in memory. */
  readonly live: ReadonlySet<string>;
  readonly nowMs: number;
  readonly problem: DesktopAwsProblem | null;
}

const isoOf = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));

const IN_FLOW = new Set<AwsFlowView["status"]>(["signing-in", "choosing-account", "choosing-role"]);

const activeProfileOf = (
  selection: AwsSessionRecord["selection"],
): DesktopAwsSessionEntry["activeProfile"] =>
  selection === null
    ? null
    : {
        accountId: selection.accountId,
        roleName: selection.roleName,
        ...(selection.accountName === undefined ? {} : { accountName: selection.accountName }),
      };

const entryOf = (record: AwsSessionRecord, input: AwsProjectionInput): DesktopAwsSessionEntry => {
  const { token } = record;
  const inFlow = input.view?.sessionId === record.id && IN_FLOW.has(input.view.status);
  const status = inFlow
    ? "signing-in"
    : token === null
      ? "signed-out"
      : token.expiresAtMs <= input.nowMs
        ? "expired"
        : input.storageFailed
          ? "storage-unavailable"
          : "valid";
  return {
    id: record.id,
    setup: record.setup,
    status,
    expiresAt: token === null ? null : isoOf(token.expiresAtMs),
    profiles: record.profiles,
    activeProfile: input.live.has(record.id) ? activeProfileOf(record.selection) : null,
    problem:
      input.problems.get(record.id) ??
      (input.storageFailed && token !== null ? "storage-unavailable" : null),
  };
};

const stepOf = (view: AwsFlowView): DesktopAwsFlow["step"] => {
  if (view.status === "choosing-account" || view.status === "choosing-role") return view.status;
  return view.deviceCode === null ? "working" : "device-code";
};

const flowOf = (view: AwsFlowView | null): DesktopAwsFlow | null => {
  if (view === null || !IN_FLOW.has(view.status)) return null;
  return {
    sessionId: view.sessionId,
    step: stepOf(view),
    deviceCode: view.deviceCode,
    accounts: view.accounts,
    selectedAccountId: view.selectedAccountId,
    roles: view.roles,
  };
};

/** Everything the renderer may see. A record's tokens and registration never pass through here. */
export const projectAwsState = (input: AwsProjectionInput): DesktopAwsState => ({
  status: input.operating ? "signing-in" : "idle",
  sessions: input.records.map((record) => entryOf(record, input)),
  importable: input.importable,
  flow: flowOf(input.view),
  problem: input.problem,
});
