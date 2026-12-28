import {
  DesktopSsmConnectionConfig,
  DesktopSsmTargetId,
  type DesktopSsmSshConfigHost,
  type DesktopSsmSshConfigIssue,
  type DesktopSsmSshConfigIssueReason,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export interface SshConfigInput {
  readonly sessionId: string;
  readonly region: string;
  readonly home: string;
}

export interface SshConfigParsed {
  readonly hosts: ReadonlyArray<DesktopSsmSshConfigHost>;
  readonly issues: ReadonlyArray<DesktopSsmSshConfigIssue>;
  /** Hosts that name no managed instance, or have an alias past the cap: counted, never listed. */
  readonly skipped: number;
}

interface Block {
  readonly aliases: ReadonlyArray<string>;
  hostName: string | undefined;
  user: string | undefined;
  identityFile: string | undefined;
  readonly forwards: string[];
}

const decodeConfig = Schema.decodeUnknownOption(DesktopSsmConnectionConfig);
const isTargetId = Schema.is(DesktopSsmTargetId);

const LOCAL_NAMES: ReadonlySet<string> = new Set(["localhost", "127.0.0.1"]);
const MAX_ID_LENGTH = 63;
const MAX_ALIAS_LENGTH = 256;
const MAX_HOSTS = 256;
const MAX_ISSUES = 512;

const unquote = (value: string): string => {
  const trimmed = value.trim();
  return trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')
    ? trimmed.slice(1, -1)
    : trimmed;
};

export const lineOf = (
  raw: string,
): { readonly keyword: string; readonly value: string } | null => {
  const line = raw.trim();
  if (line === "" || line.startsWith("#")) return null;
  const match = /^([A-Za-z]+)(?:\s*=\s*|\s+)(.*)$/.exec(line);
  return match === null ? null : { keyword: match[1]!.toLowerCase(), value: unquote(match[2]!) };
};

const slugOf = (alias: string): string =>
  alias
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, MAX_ID_LENGTH)
    .replace(/-+$/, "");

const portOf = (text: string): number | null => {
  if (!/^\d{1,5}$/.test(text)) return null;
  const port = Number(text);
  return port >= 1 && port <= 65535 ? port : null;
};

/** `[bind:]port` or `host:port`, split at the last colon so a bracketed address stays whole. */
const splitEndpoint = (text: string): { host: string | null; port: number } | null => {
  const colon = text.lastIndexOf(":");
  const port = portOf(colon < 0 ? text : text.slice(colon + 1));
  if (port === null) return null;
  return { host: colon < 0 ? null : text.slice(0, colon), port };
};

type ForwardResult =
  | { readonly ok: true; readonly localPort: number; readonly remotePort: number }
  | { readonly ok: false; readonly reason: "invalid-forward" | "forward-not-local" };

export const forwardOf = (value: string): ForwardResult => {
  const parts = value.split(/\s+/);
  const listen = parts.length === 2 ? splitEndpoint(parts[0]!) : null;
  const target = parts.length === 2 ? splitEndpoint(parts[1]!) : null;
  if (listen === null || target === null || target.host === null) {
    return { ok: false, reason: "invalid-forward" };
  }
  const bindLocal = listen.host === null || LOCAL_NAMES.has(listen.host);
  if (!bindLocal || !LOCAL_NAMES.has(target.host))
    return { ok: false, reason: "forward-not-local" };
  return { ok: true, localPort: listen.port, remotePort: target.port };
};

/** The host a `LocalForward` sends to, when it is not this machine; null for any other value. */
export const remoteTargetOf = (value: string): string | null => {
  const host = splitEndpoint(value.split(/\s+/)[1] ?? "")?.host?.replace(/^\[(.*)\]$/, "$1");
  return host === undefined || host === "::1" || LOCAL_NAMES.has(host) ? null : host;
};

const expandHome = (value: string, home: string): string | null => {
  if (value.startsWith("/")) return value;
  if (value === "~") return home;
  return value.startsWith("~/") ? `${home}${value.slice(1)}` : null;
};

/**
 * Reads the `Host` entries of an ssh config that name a managed instance. It follows no
 * `Include`, skips patterns and `Match` blocks, and reports a reason, never the file's text, for
 * whatever it leaves out.
 */
export function parseSshConfig(text: string, input: SshConfigInput): SshConfigParsed {
  const blocks: Block[] = [];
  let current: Block | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = lineOf(raw);
    if (line === null) continue;
    if (line.keyword === "host") {
      const aliases = line.value
        .split(/\s+/)
        .filter((pattern) => pattern !== "" && !/[*?!]/.test(pattern));
      current = {
        aliases,
        hostName: undefined,
        user: undefined,
        identityFile: undefined,
        forwards: [],
      };
      blocks.push(current);
    } else if (line.keyword === "match") {
      current = null;
    } else if (current !== null) {
      if (line.keyword === "hostname") current.hostName ??= line.value;
      else if (line.keyword === "user") current.user ??= line.value;
      else if (line.keyword === "identityfile") current.identityFile ??= line.value;
      else if (line.keyword === "localforward") current.forwards.push(line.value);
    }
  }

  const hosts: DesktopSsmSshConfigHost[] = [];
  const issues: DesktopSsmSshConfigIssue[] = [];
  let skipped = 0;
  for (const block of blocks) {
    for (const alias of block.aliases) {
      const report = (reason: DesktopSsmSshConfigIssueReason) => {
        if (issues.length < MAX_ISSUES) issues.push({ alias, reason });
        else skipped += 1;
      };
      const target = block.hostName ?? alias;
      if (alias.length > MAX_ALIAS_LENGTH || !isTargetId(target)) {
        skipped += 1;
        continue;
      }
      if (block.user === undefined) {
        report("no-user");
        continue;
      }
      const id = slugOf(alias);
      if (id === "") {
        report("bad-alias");
        continue;
      }
      const forwards: { localPort: number; remotePort: number }[] = [];
      for (const value of block.forwards) {
        const forward = forwardOf(value);
        if (forward.ok)
          forwards.push({ localPort: forward.localPort, remotePort: forward.remotePort });
        else report(forward.reason);
      }
      const identity =
        block.identityFile === undefined ? null : expandHome(block.identityFile, input.home);
      if (block.identityFile !== undefined && identity === null) report("identity-not-absolute");
      const config = decodeConfig({
        id,
        label: alias.slice(0, 64),
        sessionId: input.sessionId,
        region: input.region,
        targetId: target,
        kind: "ssh-over-ssm",
        sshUser: block.user,
        ...(identity === null ? {} : { identityFile: identity }),
        forwards,
      });
      if (config._tag === "None") report("invalid");
      else if (hosts.length < MAX_HOSTS) hosts.push({ alias, config: config.value });
      else skipped += 1;
    }
  }
  return { hosts, issues, skipped };
}
