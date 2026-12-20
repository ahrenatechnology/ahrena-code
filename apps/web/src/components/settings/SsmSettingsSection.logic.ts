import type {
  SsmConnectionDraft,
  SsmImportHost,
  SsmSessionCell,
  SsmState,
} from "./connectionsView";

export interface SsmActionAvailability {
  readonly start: boolean;
  readonly stop: boolean;
  readonly reconnect: boolean;
  readonly loginAndStart: boolean;
  readonly cancel: boolean;
}

export interface SsmDraftErrors {
  readonly name?: "required";
  readonly session?: "required";
  readonly user?: "required";
  readonly machine?: "machine";
  readonly remotePort?: "port";
  readonly forwards?: readonly {
    readonly localPort?: "port" | { readonly conflict: string };
    readonly remotePort?: "port";
  }[];
}

export interface SsmDraftValidation {
  readonly valid: boolean;
  readonly errors: SsmDraftErrors;
}

const MACHINE_ID = /^(i|mi)-[0-9a-z]+$/;

export function ssmActionsFor(state: SsmState, needsSignIn: boolean): SsmActionAvailability {
  const none = { start: false, stop: false, reconnect: false, loginAndStart: false, cancel: false };
  switch (state) {
    case "up":
      return { ...none, stop: true, reconnect: true };
    case "down":
    case "failing":
      return {
        ...none,
        reconnect: true,
        start: !needsSignIn,
        loginAndStart: needsSignIn,
      };
    case "stopped":
      return { ...none, start: !needsSignIn, loginAndStart: needsSignIn };
    case "starting":
    case "stopping":
      return { ...none, cancel: true };
  }
}

export function sessionNeedsSignIn(cell: SsmSessionCell): boolean {
  return cell.state !== "valid" && cell.state !== "removed";
}

function parsePort(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const port = Number(value);
  return port >= 1 && port <= 65_535 ? port : null;
}

function forwardErrors(
  draft: SsmConnectionDraft,
  others: readonly { readonly name: string; readonly localPorts: readonly number[] }[],
  editingId: string | null,
  otherIds: readonly string[],
): NonNullable<SsmDraftErrors["forwards"]> | undefined {
  const rows = draft.forwards.map((forward) => {
    const local = parsePort(forward.localPort);
    const holder =
      local === null
        ? undefined
        : others.find(
            (other, index) => otherIds[index] !== editingId && other.localPorts.includes(local),
          );
    return {
      ...(local === null
        ? { localPort: "port" as const }
        : holder === undefined
          ? {}
          : { localPort: { conflict: holder.name } }),
      ...(parsePort(forward.remotePort) === null ? { remotePort: "port" as const } : {}),
    };
  });
  return rows.some((row) => Object.keys(row).length > 0) ? rows : undefined;
}

export function validateSsmDraft(
  draft: SsmConnectionDraft,
  others: readonly {
    readonly id: string;
    readonly name: string;
    readonly localPorts: readonly number[];
  }[],
  editingId: string | null,
): SsmDraftValidation {
  const isSsh = draft.kind === "ssh-over-ssm";
  const forwards = isSsh
    ? forwardErrors(
        draft,
        others,
        editingId,
        others.map((other) => other.id),
      )
    : undefined;
  const errors: SsmDraftErrors = {
    ...(draft.name.trim() === "" ? { name: "required" as const } : {}),
    ...(draft.session === "" ? { session: "required" as const } : {}),
    ...(MACHINE_ID.test(draft.machine.trim()) ? {} : { machine: "machine" as const }),
    ...(isSsh && draft.user.trim() === "" ? { user: "required" as const } : {}),
    ...(!isSsh && parsePort(draft.remotePort) === null ? { remotePort: "port" as const } : {}),
    ...(forwards === undefined ? {} : { forwards }),
  };
  return { valid: Object.keys(errors).length === 0, errors };
}

export function draftFromImportedHost(host: SsmImportHost, region: string): SsmConnectionDraft {
  return {
    name: host.alias,
    kind: "ssh-over-ssm",
    session: "",
    region,
    machine: host.hostname,
    user: host.user ?? "",
    forwards: host.forwards.map((forward) => ({
      localPort: String(forward.localPort),
      remotePort: String(forward.remotePort),
      label: "",
    })),
    remotePort: "",
  };
}
