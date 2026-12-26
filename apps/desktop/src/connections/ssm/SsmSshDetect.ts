import { DesktopAwsRegion, DesktopSsmTargetId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { forwardOf, lineOf } from "./SsmSshConfig.ts";

export interface DetectedHost {
  readonly aliases: ReadonlyArray<string>;
  readonly target: string | null;
  readonly profile: string | null;
  readonly region: string | null;
  readonly port: number | null;
}

interface Block {
  readonly aliases: ReadonlyArray<string>;
  hostName: string | undefined;
  proxy: string | undefined;
  forward: number | null;
}

const isTargetId = Schema.is(DesktopSsmTargetId);
const isRegion = Schema.is(DesktopAwsRegion);

const SSM_COMMAND = /aws\s+ssm\s+start-session|session-manager-plugin/;

const wordsOf = (command: string): ReadonlyArray<string> =>
  [...command.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    (match) => match[1] ?? match[2] ?? match[3] ?? "",
  );

const isSsmProxy = (command: string): boolean => {
  if (SSM_COMMAND.test(command)) return true;
  const first = wordsOf(command)[0] ?? "";
  return (first.split("/").at(-1) ?? "").toLowerCase().includes("ssm");
};

const flagValue = (words: ReadonlyArray<string>, flag: string): string | null => {
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at]!;
    if (word === flag) return words[at + 1] ?? null;
    if (word.startsWith(`${flag}=`)) return word.slice(flag.length + 1);
  }
  return null;
};

const profileAndRegion = (
  command: string,
  known: ReadonlySet<string>,
): { profile: string | null; region: string | null } => {
  const words = wordsOf(command);
  const profileFlag = flagValue(words, "--profile");
  const regionFlag = flagValue(words, "--region");
  let profile = profileFlag;
  let region = regionFlag;
  if (profile === null && region === null && words.length >= 3) {
    const last = words.at(-1)!;
    if (isRegion(last)) {
      region = last;
      profile = words.at(-2)!;
    }
  }
  return {
    profile: profile !== null && known.has(profile) ? profile : null,
    region: region !== null && isRegion(region) ? region : null,
  };
};

/**
 * The `Host` blocks of an ssh config that reach a machine through SSM: a ProxyCommand that runs
 * `aws ssm start-session` or `session-manager-plugin`, a command named for ssm, or a HostName that
 * is an instance identifier. Reads text only; no ProxyCommand is ever run.
 */
export function detectSsmHosts(
  text: string,
  known: ReadonlySet<string>,
): ReadonlyArray<DetectedHost> {
  const blocks: Block[] = [];
  let current: Block | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = lineOf(raw);
    if (line === null) continue;
    if (line.keyword === "host") {
      const aliases = line.value
        .split(/\s+/)
        .filter((pattern) => pattern !== "" && !/[*?!]/.test(pattern));
      current = { aliases, hostName: undefined, proxy: undefined, forward: null };
      blocks.push(current);
    } else if (line.keyword === "match") {
      current = null;
    } else if (current !== null) {
      if (line.keyword === "hostname") current.hostName ??= line.value;
      else if (line.keyword === "proxycommand") current.proxy ??= line.value;
      else if (line.keyword === "localforward" && current.forward === null) {
        const forward = forwardOf(line.value);
        if (forward.ok) current.forward = forward.localPort;
      }
    }
  }
  const hosts: DetectedHost[] = [];
  for (const block of blocks) {
    const byTarget = block.hostName !== undefined && isTargetId(block.hostName);
    const byProxy = block.proxy !== undefined && isSsmProxy(block.proxy);
    if (block.aliases.length === 0 || (!byTarget && !byProxy)) continue;
    const named =
      block.proxy === undefined
        ? { profile: null, region: null }
        : profileAndRegion(block.proxy, known);
    hosts.push({
      aliases: block.aliases,
      target: byTarget ? block.hostName! : null,
      port: block.forward,
      ...named,
    });
  }
  return hosts;
}

export interface SshForward {
  readonly localPort: number;
  readonly remotePort: number;
}

/**
 * What the `Host` blocks that literally name one of `names` (the argv of a start command, or a
 * detected host's alias) say of that host: its forwards, the first of each local port, and every
 * alias and HostName it goes by.
 */
export function sshHostNamed(
  text: string,
  names: ReadonlyArray<string>,
): { readonly forwards: ReadonlyArray<SshForward>; readonly hostNames: ReadonlyArray<string> } {
  const forwards = new Map<number, SshForward>();
  const hostNames = new Set<string>();
  let named = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = lineOf(raw);
    if (line === null) continue;
    if (line.keyword === "host") {
      const aliases = line.value.split(/\s+/);
      named = aliases.some((alias) => names.includes(alias));
      if (named) for (const alias of aliases) if (!/[*?!]/.test(alias)) hostNames.add(alias);
    } else if (line.keyword === "match") named = false;
    else if (named && line.keyword === "hostname") hostNames.add(line.value);
    else if (named && line.keyword === "localforward") {
      const forward = forwardOf(line.value);
      if (forward.ok && !forwards.has(forward.localPort))
        forwards.set(forward.localPort, {
          localPort: forward.localPort,
          remotePort: forward.remotePort,
        });
    }
  }
  return { forwards: [...forwards.values()], hostNames: [...hostNames] };
}
