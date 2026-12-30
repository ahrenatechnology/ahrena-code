// oxlint-disable effecttsgo/node-builtin-import -- Read-only identity checks on Claude Code homes.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import type { ProviderInstanceConfig } from "@t3tools/contracts";
import type { Source } from "./knowledgeImport.ts";
import { instanceClaudeConfigDirs } from "./readRoots.ts";

export interface ClaudeMemoryCandidate {
  readonly account: string;
  readonly directory: string;
}
export interface ClaudeMemoryHomes {
  readonly homes: readonly string[];
  // Every project root the server knows, deleted ones included.
  readonly roots: readonly string[];
  readonly choice?: ClaudeMemoryCandidate;
}

/** `~/.claude`, the launcher's `CLAUDE_CONFIG_DIR`, and each Claude instance's home in settings. */
export const claudeAccountHomes = (
  home: string,
  environment: Readonly<Record<string, string | undefined>>,
  instances: ReadonlyArray<ProviderInstanceConfig>,
) => {
  const inherited = environment.CLAUDE_CONFIG_DIR?.trim();
  return [
    NodePath.join(home, ".claude"),
    ...(inherited ? [NodePath.resolve(home, inherited)] : []),
    ...(instanceClaudeConfigDirs(instances, home) ?? []),
  ];
};

/** The folder name Claude Code keeps a cwd's project data under, in `<config dir>/projects`. */
export const claudeProjectFolder = (root: string) => root.replace(/[^a-zA-Z0-9]/gu, "-");
const real = (path: string) => NodeFSP.realpath(path).catch(() => undefined);
export const sameCandidate = (a: ClaudeMemoryCandidate, b: ClaudeMemoryCandidate) =>
  a.account === b.account && a.directory === b.directory;

// The encoded folder name alone never proves ownership: an ambiguous name, or a directory whose
// real path leaves its account home, is never offered.
export async function discoverClaudeMemory(
  root: string,
  { homes, roots }: Pick<ClaudeMemoryHomes, "homes" | "roots">,
): Promise<ClaudeMemoryCandidate[]> {
  if (!NodePath.isAbsolute(root) || (await real(root)) !== root) return [];
  const folder = claudeProjectFolder(root);
  if (roots.some((other) => other !== root && claudeProjectFolder(other) === folder)) return [];
  const accounts = new Set<string>();
  const candidates: ClaudeMemoryCandidate[] = [];
  for (const home of homes) {
    if (!NodePath.isAbsolute(home)) continue;
    const account = await real(home);
    if (!account || accounts.has(account)) continue;
    accounts.add(account);
    const directory = await real(NodePath.join(account, "projects", folder, "memory"));
    if (!directory || !directory.startsWith(account + NodePath.sep)) continue;
    if (!(await NodeFSP.lstat(directory)).isDirectory()) continue;
    candidates.push({ account, directory });
  }
  return candidates;
}

// The binding is the person's confirmation on a knowledge-import grant. A source the person did
// not pick is opened only when it is the one candidate; a session reads only a confirmed one.
type GrantError = "invalid" | "stale" | "storage";
export const resolveClaudeBinding = Effect.fn("ClaudeMemoryBinding.resolve")(function* (input: {
  readonly candidates: readonly ClaudeMemoryCandidate[];
  readonly choice?: ClaudeMemoryCandidate;
  readonly confirmedOnly: boolean;
  readonly open: (
    candidate: ClaudeMemoryCandidate,
  ) => Effect.Effect<Source | undefined, "unavailable" | "not_connected">;
  readonly confirmed: (source: Source) => Effect.Effect<boolean, GrantError>;
}) {
  const { choice } = input;
  const offered = choice
    ? input.candidates.filter((candidate) => sameCandidate(candidate, choice))
    : input.candidates;
  const sources: Source[] = [];
  for (const candidate of offered) {
    const source = yield* input.open(candidate);
    if (source) sources.push(source);
  }
  if (!input.confirmedOnly && (choice || sources.length === 1))
    return sources.length === 1 ? sources[0] : undefined;
  const bound = yield* Effect.filter(sources, input.confirmed);
  return bound.length === 1 ? bound[0] : undefined;
});
