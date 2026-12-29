import {
  DESKTOP_SSM_MACHINE_ID_MAX_LENGTH,
  DESKTOP_SSM_MACHINE_LABEL_MAX_LENGTH,
} from "@t3tools/contracts";
import type { MachineCommand, MachineEntry } from "./SsmMachinesFile.ts";
import {
  sshDestination,
  sshHostNamed,
  type DetectedHost,
  type SshForward,
} from "./SsmSshDetect.ts";

export type MachineSource = "machines-json" | "ssh-config";

export interface MachineSpec {
  readonly id: string;
  readonly label: string;
  readonly source: MachineSource;
  readonly port: number | null;
  readonly remotePort: number | null;
  /** Every `LocalForward` of the ssh host the start command names; empty when it names none. */
  readonly forwards: ReadonlyArray<SshForward>;
  /** The aliases and HostNames of that host, which no line of output may show. */
  readonly hostNames: ReadonlyArray<string>;
  readonly start: MachineCommand & { readonly timeoutSeconds: number };
  readonly stop: MachineCommand | null;
  readonly profile: string | null;
  readonly region: string | null;
}

export type DroppedReason = "id-collision" | "too-many";

const MAX_MACHINES = 64;
const START_TIMEOUT_SECONDS = 180;
const SAFE_ALIAS = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,63}$/;

const idOf = (prefix: string, name: string): string =>
  `${prefix}-${name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")}`.slice(0, DESKTOP_SSM_MACHINE_ID_MAX_LENGTH);

type ForwardingAlias = { readonly name: string; readonly forwards: ReadonlyArray<SshForward> };

/** The safe alias whose ssh host carries the most forwards, the first on a tie. */
function forwardingAlias(
  aliases: ReadonlyArray<string>,
  sshConfig: string,
): ForwardingAlias | undefined {
  let best: ForwardingAlias | undefined;
  for (const name of aliases.filter((candidate) => SAFE_ALIAS.test(candidate))) {
    const { forwards } = sshHostNamed(sshConfig, [name], name);
    if (best === undefined || forwards.length > best.forwards.length) best = { name, forwards };
  }
  return best;
}

/**
 * The machines of one reading: machines.json entries first, then the detected ssh hosts the file
 * does not already name. A detected host's commands are the fixed ssh argv with its alias as the
 * only variable.
 */
export function buildMachines(input: {
  readonly entries: ReadonlyArray<MachineEntry>;
  readonly detected: ReadonlyArray<DetectedHost>;
  readonly sshPath: string;
  readonly savedTargets: ReadonlySet<string>;
  readonly takenIds: ReadonlySet<string>;
  /** The flattened ssh config, which says where each forwarded port goes; null when there is none. */
  readonly sshConfig?: string | null;
}): {
  readonly machines: ReadonlyArray<MachineSpec>;
  readonly dropped: ReadonlyArray<DroppedReason>;
} {
  const machines: MachineSpec[] = [];
  const dropped: DroppedReason[] = [];
  const used = new Set(input.takenIds);
  const sshFields = (
    names: ReadonlyArray<string>,
    destination: string | null,
    port: number | null,
  ) => {
    const host = sshHostNamed(input.sshConfig ?? "", names, destination);
    const own = host.forwards.find((forward) => forward.localPort === port);
    return { remotePort: own?.remotePort ?? null, ...host };
  };
  const place = (spec: MachineSpec) => {
    if (used.has(spec.id)) dropped.push("id-collision");
    else if (machines.length >= MAX_MACHINES) dropped.push("too-many");
    else {
      used.add(spec.id);
      machines.push(spec);
    }
  };

  const named = new Set<string>();
  for (const entry of input.entries) {
    for (const argument of [...entry.start.argv, ...(entry.stop?.argv ?? [])]) named.add(argument);
    place({
      id: idOf("mj", entry.id),
      label: entry.label,
      source: "machines-json",
      port: entry.port,
      ...sshFields(entry.start.argv, sshDestination(entry.start.argv), entry.port),
      start: entry.start,
      stop: entry.stop,
      profile: entry.cloudProfile,
      region: null,
    });
  }

  for (const host of input.detected) {
    if (host.aliases.some((alias) => named.has(alias))) continue;
    if (host.target !== null && input.savedTargets.has(host.target)) continue;
    const alias = forwardingAlias(host.aliases, input.sshConfig ?? "");
    if (alias === undefined) continue;
    const port = host.port ?? alias.forwards[0]?.localPort ?? null;
    place({
      id: idOf("sc", alias.name),
      label: alias.name.slice(0, DESKTOP_SSM_MACHINE_LABEL_MAX_LENGTH),
      source: "ssh-config",
      port,
      ...sshFields([alias.name], alias.name, port),
      start: {
        argv: [
          input.sshPath,
          "-f",
          "-N",
          "-o",
          "ControlPersist=no",
          "-o",
          "ConnectTimeout=120",
          alias.name,
        ],
        timeoutSeconds: START_TIMEOUT_SECONDS,
      },
      stop: { argv: [input.sshPath, "-O", "exit", alias.name], timeoutSeconds: null },
      profile: host.profile,
      region: host.region,
    });
  }
  return { machines, dropped };
}
