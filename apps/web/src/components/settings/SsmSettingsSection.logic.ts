import type { SsmConnectionDraft, SsmConnectionView, SsmImportHost } from "./connectionsView";

export const MAX_SSM_FORWARDS = 64;
const MAX_NAME_LENGTH = 64;

export interface SsmDraftErrors {
  readonly name?: "required";
  readonly session?: "required";
  readonly user?: "required";
  readonly machine?: "machine";
  readonly remotePort?: "port";
  readonly forwards?: readonly {
    readonly localPort?: "port" | "duplicate" | { readonly conflict: string };
    readonly remotePort?: "port";
    readonly label?: "label";
  }[];
}

export interface SsmDraftValidation {
  readonly valid: boolean;
  readonly errors: SsmDraftErrors;
}

interface SsmOther {
  readonly id: string;
  readonly name: string;
  readonly localPorts: readonly number[];
}

/** The same shapes the contract accepts, so a draft that passes here is not refused on the wire. */
const MACHINE_ID = /^m?i-[0-9a-f]{8,17}$/;
const SSH_USER = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const CONTROL_CHARACTER = /\p{Cc}/u;

const validLabel = (value: string): boolean =>
  value.length <= MAX_NAME_LENGTH && !CONTROL_CHARACTER.test(value);

export function parsePort(value: string): number | null {
  if (!/^\d+$/.test(value.trim())) return null;
  const port = Number(value);
  return port >= 1 && port <= 65_535 ? port : null;
}

function forwardErrors(
  draft: SsmConnectionDraft,
  others: readonly SsmOther[],
): NonNullable<SsmDraftErrors["forwards"]> | undefined {
  const seen = new Set<number>();
  const rows = draft.forwards.map((forward) => {
    const local = parsePort(forward.localPort);
    const holder =
      local === null ? undefined : others.find((other) => other.localPorts.includes(local));
    const repeated = local !== null && seen.has(local);
    if (local !== null) seen.add(local);
    return {
      ...(local === null
        ? { localPort: "port" as const }
        : holder !== undefined
          ? { localPort: { conflict: holder.name } }
          : repeated
            ? { localPort: "duplicate" as const }
            : {}),
      ...(parsePort(forward.remotePort) === null ? { remotePort: "port" as const } : {}),
      ...(validLabel(forward.label.trim()) ? {} : { label: "label" as const }),
    };
  });
  return rows.some((row) => Object.keys(row).length > 0) ? rows : undefined;
}

export function validateSsmDraft(
  draft: SsmConnectionDraft,
  others: readonly SsmOther[],
  editingId: string | null,
): SsmDraftValidation {
  const isSsh = draft.kind === "ssh-over-ssm";
  const name = draft.name.trim();
  const forwards = isSsh
    ? forwardErrors(
        draft,
        others.filter((other) => other.id !== editingId),
      )
    : undefined;
  const errors: SsmDraftErrors = {
    ...(name === "" || !validLabel(name) ? { name: "required" as const } : {}),
    ...(draft.session === "" ? { session: "required" as const } : {}),
    ...(MACHINE_ID.test(draft.machine.trim()) ? {} : { machine: "machine" as const }),
    ...(isSsh && !SSH_USER.test(draft.user.trim()) ? { user: "required" as const } : {}),
    ...(!isSsh && parsePort(draft.remotePort) === null ? { remotePort: "port" as const } : {}),
    ...(isSsh && draft.forwards.length > MAX_SSM_FORWARDS
      ? { forwards: draft.forwards.map(() => ({ label: "label" as const })) }
      : {}),
    ...(forwards === undefined || draft.forwards.length > MAX_SSM_FORWARDS ? {} : { forwards }),
  };
  return { valid: Object.keys(errors).length === 0, errors };
}

/** The draft of a saved connection: the ports it forwards, each with its label, and the identity file it keeps. */
export function draftFromConnection(connection: SsmConnectionView): SsmConnectionDraft {
  const isSsh = connection.kind === "ssh-over-ssm";
  return {
    name: connection.name,
    kind: connection.kind,
    session: connection.session.state === "removed" ? "" : connection.session.name,
    region: connection.region,
    machine: connection.machine,
    user: connection.user ?? "",
    forwards: isSsh
      ? connection.ports.map((port) => ({
          localPort: port.localPort === null ? "" : String(port.localPort),
          remotePort: String(port.remotePort),
          label: port.label ?? "",
        }))
      : [],
    remotePort: isSsh ? "" : String(connection.ports[0]?.remotePort ?? ""),
    identityFile: connection.identityFile,
  };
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
    identityFile: host.identityFile,
  };
}
