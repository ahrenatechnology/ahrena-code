/*
 * Points `gh` commands that read or write GitHub through its API at Ahrena Code's own tools, which
 * share one cache and rate budget. A command is denied only when a tool can do exactly what it asks
 * in the repository it targets; anything this file does not fully understand runs. See `#604`.
 */
import {
  COMMAND_PREFIXES,
  cdTarget,
  commandWords,
  splitSimpleCommands,
} from "./claudeCdGitGuard.ts";

export interface GhRepository {
  readonly host: string;
  readonly owner: string;
  readonly name: string;
}

export interface GhCommandContext {
  readonly repository: GhRepository;
  readonly threadCwd: string | null;
  readonly shellCwd: string | null;
  /** False where the thread refuses the Ahrena tools that change something. */
  readonly canWrite: boolean;
}

type ValueCheck = (value: string) => boolean;

/** Flag spellings are space separated, such as `-t --title`. */
interface GhArguments {
  readonly values?: Readonly<Record<string, ValueCheck>>;
  readonly switches?: ReadonlyArray<string>;
  readonly target?: "pr" | "issue";
  readonly needsTarget?: boolean;
}

interface GhRow {
  readonly command: string;
  /** Null where no tool does the job yet, so the command runs. */
  readonly tool: string | null;
  readonly writes: boolean;
  /** How to make the same call; `{repo}` and `{issueUrl}` stand for the thread's repository. */
  readonly how: string;
  readonly args: GhArguments;
}

const anyValue: ValueCheck = () => true;
const oneOf =
  (...allowed: ReadonlyArray<string>): ValueCheck =>
  (value) =>
    allowed.includes(value);
const jsonFields = (allowed: string): ValueCheck => {
  const known = new Set(allowed.split(" "));
  return (value) => value.split(",").every((field) => known.has(field));
};
const pageSize: ValueCheck = (value) => /^\d+$/.test(value) && Number(value) <= 100;

const jsonOutput = (fields: string) => ({
  "--json": jsonFields(fields),
  "-q --jq": anyValue,
  "-t --template": anyValue,
});
const text = { "-b --body": anyValue, "-F --body-file": anyValue };

const reads = (command: string, tool: string, how: string, args: GhArguments): GhRow => ({
  command,
  tool,
  writes: false,
  how,
  args,
});
const writes = (command: string, tool: string, how: string, args: GhArguments): GhRow => ({
  command,
  tool,
  writes: true,
  how,
  args,
});
const passes = (command: string): GhRow => ({
  command,
  tool: null,
  writes: false,
  how: "",
  args: {},
});

const prStatus: GhArguments = { target: "pr" };
const issueStatus: GhArguments = { target: "issue", needsTarget: true };

export const GH_TOOL_ROWS: ReadonlyArray<GhRow> = [
  reads(
    "pr view",
    "pull_request_read",
    "with the pull request number (omit it for this branch's), adding `include` for body, checks, comments or threads",
    {
      target: "pr",
      values: jsonOutput(
        "number url title state isDraft author headRefName baseRefName headRefOid mergeable autoMergeRequest statusCheckRollup body comments reviews",
      ),
      switches: ["-c --comments"],
    },
  ),
  reads("pr checks", "pull_request_read", 'with `include: ["checks"]`', {
    target: "pr",
    values: jsonOutput("name state bucket link description"),
  }),
  reads("pr diff", "pull_request_read", 'with `include: ["diff"]`', {
    target: "pr",
    values: { "--color": anyValue },
    switches: ["--name-only", "--patch"],
  }),
  reads("pr list", "pull_request_list", "with `state` and `limit`", {
    values: {
      "-s --state": oneOf("open", "closed", "merged", "all"),
      "-L --limit": pageSize,
      "-A --author": oneOf("@me"),
      ...jsonOutput(
        "number title url author headRefName baseRefName state isDraft reviewDecision updatedAt",
      ),
    },
  }),
  writes("pr create", "pull_request_create", "with `title`, `body`, `base`, `head` and `draft`", {
    values: {
      "-t --title": anyValue,
      ...text,
      "-B --base": anyValue,
      // A fork's head is spelled owner:branch, which the tool does not take.
      "-H --head": (value) => !value.includes(":"),
      "-l --label": anyValue,
    },
    switches: ["-d --draft", "-f --fill", "--fill-first", "--fill-verbose"],
  }),
  writes("pr edit", "pull_request_update", "with `title`, `body`, labels or reviewers", {
    target: "pr",
    values: {
      "-t --title": anyValue,
      ...text,
      "--add-label": anyValue,
      "--remove-label": anyValue,
      "--add-reviewer": anyValue,
    },
  }),
  writes("pr ready", "pull_request_update", "with `ready: true`", prStatus),
  writes("pr close", "pull_request_update", 'with `state: "closed"`', prStatus),
  writes("pr reopen", "pull_request_update", 'with `state: "open"`', prStatus),
  writes("pr comment", "pull_request_respond", "with `body`", { target: "pr", values: text }),
  writes("pr review", "pull_request_review", "with `verdict` and `body`", {
    target: "pr",
    values: text,
    switches: ["-a --approve", "-r --request-changes", "-c --comment"],
  }),
  writes("pr merge", "pull_request_merge", "with `expectedHeadSha`, `method` and `auto`", {
    target: "pr",
    values: { "--match-head-commit": anyValue },
    switches: ["-s --squash", "-m --merge", "-r --rebase", "--auto"],
  }),
  reads("issue view", "read_issue", "with `url: {issueUrl}`", {
    target: "issue",
    needsTarget: true,
    values: jsonOutput(
      "number url title state author assignees labels createdAt updatedAt closedAt body comments",
    ),
    switches: ["-c --comments"],
  }),
  reads("issue list", "list_issues", "with `state` and `limit`", {
    values: {
      "-s --state": oneOf("open", "closed", "all"),
      "-L --limit": pageSize,
      ...jsonOutput("number title state url author assignees labels updatedAt"),
    },
  }),
  writes("issue create", "create_issue", "with `scope: {repo}`, `title` and `body`", {
    values: {
      "-t --title": anyValue,
      ...text,
      "-l --label": anyValue,
      "-a --assignee": (value) => value !== "@me",
    },
  }),
  writes("issue comment", "comment_on_issue", "with `url: {issueUrl}` and `body`", {
    target: "issue",
    needsTarget: true,
    values: text,
  }),
  writes(
    "issue close",
    "set_issue_state",
    'with `url: {issueUrl}` and `state: "closed"`',
    issueStatus,
  ),
  writes(
    "issue reopen",
    "set_issue_state",
    'with `url: {issueUrl}` and `state: "open"`',
    issueStatus,
  ),
  // No tool does these yet; `ci_logs` and `ci_rerun` only reach a pull request's failing checks.
  passes("issue edit"),
  passes("repo view"),
  passes("run list"),
  passes("run view"),
  passes("run rerun"),
  passes("release view"),
  passes("workflow view"),
  passes("api"),
  passes("search"),
];

/*
 * A subagent definition may leave out MCP tools, and the SDK does not say which it kept, so only
 * the built-in type listed with every tool is steered.
 */
const SUBAGENT_TYPES_WITH_EVERY_TOOL: ReadonlySet<string> = new Set(["general-purpose"]);

export function ghApiGuardApplies(caller: {
  readonly agent_id?: string | undefined;
  readonly agent_type?: string | undefined;
}): boolean {
  if (caller.agent_id === undefined) return true;
  return SUBAGENT_TYPES_WITH_EVERY_TOOL.has(caller.agent_type ?? "");
}

const usable = (row: GhRow, canWrite: boolean): row is GhRow & { readonly tool: string } =>
  row.tool !== null && (canWrite || !row.writes);

/* The shell splitter skips heredocs only outside quotes; `"$(cat <<EOF ...)"` is inside them. */
function dropHeredocs(command: string): string {
  return command.replace(
    /(?<!<)<<(?!<)-?[ \t]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n(?:[\s\S]*?\n)??\t*\2(?=\n|\)|$)/g,
    "$3",
  );
}

interface GhInvocation {
  readonly positionals: ReadonlyArray<string>;
  readonly values: ReadonlyArray<readonly [flag: string, value: string]>;
  readonly switches: ReadonlyArray<string>;
}

interface ParseState {
  readonly words: ReadonlyArray<string>;
  index: number;
  readonly positionals: Array<string>;
  readonly values: Array<readonly [string, string]>;
  readonly switches: Array<string>;
  repositories: Array<string>;
}

const spells = (spellings: string, flag: string): boolean => spellings.split(" ").includes(flag);

function valueCheck(row: GhRow | undefined, flag: string): ValueCheck | undefined {
  return Object.entries(row?.args.values ?? {}).find(([spellings]) => spells(spellings, flag))?.[1];
}

/** Reads one flag, or a cluster of short ones; false when the row does not know it. */
function readFlag(state: ParseState, row: GhRow | undefined, word: string): boolean {
  const long = word.startsWith("--");
  const equals = word.indexOf("=");
  const flag = long ? (equals === -1 ? word : word.slice(0, equals)) : word.slice(0, 2);
  const attached = long
    ? equals === -1
      ? null
      : word.slice(equals + 1)
    : word.slice(2).replace(/^=/, "") || null;
  const isRepository = flag === "-R" || flag === "--repo";
  if (isRepository || valueCheck(row, flag) !== undefined) {
    const value = attached ?? state.words[++state.index] ?? "";
    if (isRepository) state.repositories.push(value);
    else state.values.push([flag, value]);
    return true;
  }
  if (!row?.args.switches?.some((spellings) => spells(spellings, flag))) return false;
  state.switches.push(flag);
  if (long || attached === null) return true;
  return readFlag(state, row, `-${attached}`);
}

/** Skips a redirection; false when it sends the output to a file, which a tool call cannot do. */
function readRedirect(state: ParseState, redirect: RegExpExecArray): boolean {
  const [, stream, operator, attached] = redirect;
  const target = attached || state.words[++state.index];
  if (operator?.startsWith("<") || stream === "2") return true;
  return target === "/dev/null" || target?.startsWith("&") === true;
}

function readWord(state: ParseState, row: GhRow | undefined): boolean {
  const word = state.words[state.index] ?? "";
  const redirect = /^(&|\d*)(>>?\|?|<<<|<)(.*)$/.exec(word);
  if (redirect !== null) return readRedirect(state, redirect);
  if (word.length > 1 && word.startsWith("-")) return readFlag(state, row, word);
  state.positionals.push(word);
  return true;
}

/** The row a `gh` command names and its arguments; null when the row does not cover them. */
function parseGh(
  words: ReadonlyArray<string>,
): { readonly row: GhRow; readonly call: GhInvocation; readonly repositories: string[] } | null {
  const state: ParseState = {
    words,
    index: 1,
    positionals: [],
    values: [],
    switches: [],
    repositories: [],
  };
  for (; state.index < words.length && state.positionals.length < 2; state.index += 1) {
    if (!readWord(state, undefined)) return null;
  }
  const command = state.positionals.splice(0, 2).join(" ");
  const row = GH_TOOL_ROWS.find((candidate) => candidate.command === command);
  if (row === undefined) return null;
  for (; state.index < words.length; state.index += 1) {
    if (!readWord(state, row)) return null;
  }
  return { row, call: state, repositories: state.repositories };
}

/** `owner/name`, `host/owner/name` or a repository URL, compared without case. */
function isRepository(spec: string, repository: GhRepository): boolean {
  const parts = spec
    .replace(/^https?:\/\//, "")
    .replace(/(\.git)?\/?$/, "")
    .toLowerCase()
    .split("/");
  const full = [repository.host, repository.owner, repository.name].map((part) =>
    part.toLowerCase(),
  );
  return parts.join("/") === full.slice(full.length - Math.max(parts.length, 2)).join("/");
}

/** Whether the positional argument is one the tool takes, in the thread's repository. */
function coversTarget(row: GhRow, call: GhInvocation, repository: GhRepository): boolean {
  const [target, ...extra] = call.positionals;
  if (target === undefined) return row.args.needsTarget !== true;
  if (row.args.target === undefined || extra.length > 0) return false;
  if (/^\d+$/.test(target)) return true;
  const link = /^https:\/\/([^/]+\/[^/]+\/[^/]+)\/(pull|issues)\/\d+\/?$/.exec(target);
  const kind = row.args.target === "pr" ? "pull" : "issues";
  return link !== null && link[2] === kind && isRepository(link[1] ?? "", repository);
}

function covers(row: GhRow, call: GhInvocation, repository: GhRepository): boolean {
  return (
    coversTarget(row, call, repository) &&
    call.values.every(([flag, value]) => valueCheck(row, flag)?.(value) === true)
  );
}

function isInside(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

/** Whether a `cd` certainly stays in the thread's directory, and so in its repository. */
function staysInside(target: string, root: string | null): boolean {
  if (/(^|\/)\.\.(\/|$)|[$`]|^[-~]/.test(target)) return false;
  return !target.startsWith("/") || (root !== null && isInside(target, root));
}

/** What the commands before a `gh` say about which repository it will reach. */
interface ShellState {
  inside: boolean;
  elsewhere: boolean;
}

function trackShell(
  state: ShellState,
  simple: ReadonlyArray<string>,
  context: GhCommandContext,
): void {
  for (const word of simple) {
    const assignment = /^GH_(REPO|HOST)=(.*)$/.exec(word);
    if (assignment === null) continue;
    const value = assignment[2] ?? "";
    const matches =
      assignment[1] === "HOST"
        ? value.toLowerCase() === context.repository.host.toLowerCase()
        : isRepository(value, context.repository);
    state.elsewhere ||= !matches;
  }
  const words = commandWords(simple);
  if (words[0] === "pushd") state.inside = false;
  const target = cdTarget(words);
  if (target !== null) state.inside &&= staysInside(target, context.threadCwd);
}

/** The words of a simple command from its program on, past `if`, `then` and assignments. */
function programWords(simple: ReadonlyArray<string>): ReadonlyArray<string> {
  let words = commandWords(simple);
  while (COMMAND_PREFIXES.has(words[0] ?? "")) words = commandWords(words.slice(1));
  return words;
}

export interface GhToolUse {
  readonly tool: string;
  readonly reason: string;
}

function denial(row: GhRow & { readonly tool: string }, repository: GhRepository): GhToolUse {
  const { host, owner, name } = repository;
  const how = row.how
    .replace("{repo}", `"${owner}/${name}"`)
    .replace("{issueUrl}", `"https://${host}/${owner}/${name}/issues/<number>"`);
  return {
    tool: row.tool,
    reason: `Denied: Ahrena Code has a tool for \`gh ${row.command}\`. Call \`mcp__ahrena-code__${row.tool}\` ${how}.`,
  };
}

function toolFor(simple: ReadonlyArray<string>, context: GhCommandContext): GhToolUse | null {
  const words = programWords(simple);
  if (words[0] !== "gh" && !words[0]?.endsWith("/gh")) return null;
  const parsed = parseGh(words);
  if (parsed === null || !usable(parsed.row, context.canWrite)) return null;
  const here = parsed.repositories.every((spec) => isRepository(spec, context.repository));
  if (!here || !covers(parsed.row, parsed.call, context.repository)) return null;
  return denial(parsed.row, context.repository);
}

/** The first `gh` call in a Bash command that an Ahrena Code tool replaces. */
export function findGhApiUse(command: string, context: GhCommandContext): GhToolUse | null {
  const root = context.threadCwd;
  const shell: ShellState = {
    inside: root === null || context.shellCwd === null || isInside(context.shellCwd, root),
    elsewhere: false,
  };
  for (const simple of splitSimpleCommands(dropHeredocs(command))) {
    trackShell(shell, simple, context);
    if (!shell.inside || shell.elsewhere) continue;
    const use = toolFor(simple, context);
    if (use !== null) return use;
  }
  return null;
}

/** The system prompt's account of the same table, so it never names what the hook lets through. */
export function ghApiGuardRules(canWrite: boolean): string {
  const commands = new Map<string, Array<string>>();
  for (const row of GH_TOOL_ROWS) {
    if (!usable(row, canWrite)) continue;
    commands.set(row.tool, [...(commands.get(row.tool) ?? []), `\`gh ${row.command}\``]);
  }
  return [
    "In this repository, use Ahrena Code's tools for these `gh` commands, which are denied:",
    ...[...commands].map(([tool, replaced]) => `- ${replaced.join(", ")}: \`${tool}\``),
    "Other `gh` and `git` commands, and options a tool cannot serve, run as usual.",
  ].join("\n");
}
