/*
 * Points `gh` commands that read or write GitHub through its API at Ahrena Code's own tools, which
 * share one cache and rate budget. A command is denied only when a tool can do exactly what it asks
 * in the repository it targets; anything this file does not fully understand runs. See `#604`.
 */
import {
  COMMAND_PREFIXES,
  cdTarget,
  commandWords,
  type ShellSegment,
  splitShellSegments,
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
  /** False where writes run as typed: their tool is refused, or would not ask first. */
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
  readonly tool: string;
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

/* The tools take logins, not gh's `@me` or `@copilot`. */
const notAlias: ValueCheck = (value) => !value.split(",").some((name) => name.startsWith("@"));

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
const prStatus: GhArguments = { target: "pr" };
const issueStatus: GhArguments = { target: "issue", needsTarget: true };

/* A command with no row runs: no tool does its job, as with `gh run`. */
export const GH_TOOL_ROWS: ReadonlyArray<GhRow> = [
  reads(
    "pr view",
    "pull_request_read",
    "with the pull request number (omit it for the thread's branch), adding `include` for body, checks, comments or threads",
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
  reads(
    "pr list",
    "pull_request_list",
    'with `state`, `limit` and, for `--author @me`, `involvement: "authored"`',
    {
      values: {
        // The tool's `closed` leaves out merged pull requests, which gh's includes.
        "-s --state": oneOf("open", "merged", "all"),
        "-L --limit": pageSize,
        "-A --author": oneOf("@me"),
        ...jsonOutput(
          "number title url author headRefName baseRefName state isDraft reviewDecision updatedAt",
        ),
      },
    },
  ),
  writes(
    "pr create",
    "pull_request_create",
    "with `title`, `body`, `base`, `head`, `draft` and `labels`",
    {
      values: {
        "-t --title": anyValue,
        ...text,
        "-B --base": anyValue,
        // A fork's head is spelled owner:branch, which the tool does not take.
        "-H --head": (value) => !value.includes(":"),
        "-l --label": anyValue,
      },
      switches: ["-d --draft"],
    },
  ),
  writes("pr edit", "pull_request_update", "with `title`, `body`, labels or reviewers", {
    target: "pr",
    values: {
      "-t --title": anyValue,
      ...text,
      "--add-label": anyValue,
      "--remove-label": anyValue,
      "--add-reviewer": notAlias,
    },
  }),
  writes("pr ready", "pull_request_update", "with `ready: true`", prStatus),
  writes("pr close", "pull_request_update", 'with `state: "closed"`', prStatus),
  writes("pr reopen", "pull_request_update", 'with `state: "open"`', prStatus),
  writes("pr comment", "pull_request_respond", "with `body`", { target: "pr", values: text }),
  writes(
    "pr review",
    "pull_request_review",
    "with `verdict`, `body` and, to approve, `expectedHeadSha`",
    {
      target: "pr",
      values: text,
      switches: ["-a --approve", "-r --request-changes", "-c --comment"],
    },
  ),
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
  writes(
    "issue create",
    "create_issue",
    "with `scope: {repo}`, `title`, `body`, `labels` and `assignees`",
    {
      values: {
        "-t --title": anyValue,
        ...text,
        "-l --label": anyValue,
        "-a --assignee": notAlias,
      },
    },
  ),
  writes("issue comment", "comment_on_issue", "with `url: {issueUrl}` and `body`", {
    target: "issue",
    needsTarget: true,
    values: text,
  }),
  writes(
    "issue close",
    "set_issue_state",
    'with `url: {issueUrl}` and `state: "Completed"`, or a closed state `read_issue` lists',
    issueStatus,
  ),
  writes(
    "issue reopen",
    "set_issue_state",
    'with `url: {issueUrl}` and `state: "Open"`, or an open state `read_issue` lists',
    issueStatus,
  ),
  writes("issue edit", "update_issue_labels", "with `url: {issueUrl}`, `add` and `remove`", {
    target: "issue",
    needsTarget: true,
    values: { "--add-label": anyValue, "--remove-label": anyValue },
  }),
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

const usable = (row: GhRow, canWrite: boolean): boolean => canWrite || !row.writes;

/* Heredoc scanning is quadratic on hostile input, so a longer command runs unread. */
const MAX_COMMAND_LENGTH = 8 * 1024;

/* The shell splitter skips heredocs only outside quotes; `"$(cat <<EOF ...)"` is inside them. */
function dropHeredocs(command: string): {
  readonly rest: string;
  readonly bodies: ReadonlyArray<string>;
} {
  const bodies: Array<string> = [];
  const rest = command.replace(
    /(?<!<)<<(?!<)-?[ \t]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n((?:[\s\S]*?\n)??)\t*\2(?=\n|\)|$)/g,
    (_match, _quote, _delimiter, after: string, body: string) => {
      bodies.push(body);
      return after;
    },
  );
  return { rest, bodies };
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

const REDIRECT = /^(&|\d*)(>>?\|?|<<<|<)(.*)$/;

/** Skips a redirection; false when it sends the output to a file, which a tool call cannot do. */
function readRedirect(state: ParseState, redirect: RegExpExecArray): boolean {
  const [, stream, operator, attached] = redirect;
  const target = attached || state.words[++state.index];
  if (operator?.startsWith("<") || stream === "2") return true;
  return target === "/dev/null" || target?.startsWith("&") === true;
}

function readWord(state: ParseState, row: GhRow | undefined): boolean {
  const word = state.words[state.index] ?? "";
  const redirect = REDIRECT.exec(word);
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
  /** Where the next command runs; null when the thread has no directory to say. */
  directory: string | null;
  moved: boolean;
  inside: boolean;
  elsewhere: boolean;
}

/* These pick another login or repository than the tools use. */
const ELSEWHERE_ASSIGNMENT =
  /^(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|GH_CONFIG_DIR|GIT_DIR|GIT_WORK_TREE)=/;

function trackShell(
  state: ShellState,
  simple: ReadonlyArray<string>,
  context: GhCommandContext,
): void {
  for (const word of simple) {
    state.elsewhere ||= ELSEWHERE_ASSIGNMENT.test(word);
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
  if (target === null) return;
  state.inside &&= staysInside(target, context.threadCwd);
  state.moved = true;
  if (target.startsWith("/")) state.directory = target;
  else if (state.directory !== null) state.directory = `${state.directory}/${target}`;
}

const isAndTail = (segment: ShellSegment | undefined): boolean =>
  segment?.end === "&" && segment.words.length === 0;

/**
 * A `cd` in a subshell, pipe or background job does not move the commands after it, and one that
 * follows another command may not run at all, so only the `cd`s that open a command count.
 */
function mayNotMove(segments: ReadonlyArray<ShellSegment>): boolean {
  const isCd = ({ words }: ShellSegment) => cdTarget(programWords(words)) !== null;
  if (!segments.some(isCd)) return false;
  // `&&` leaves an empty segment, which is not a command.
  const commands = segments.filter(({ words }) => words.length > 0);
  const firstOther = commands.findIndex(
    ({ words, end }) => end === "||" || cdTarget(commandWords(words)) === null,
  );
  // The first other command counts too: it may be a `cd` behind `{` or `if`, or before `||`.
  if (commands.slice(firstOther).some(isCd)) return true;
  return segments.some(
    (segment, index) =>
      segment.backticked ||
      segment.end === "(" ||
      segment.end === "|" ||
      // `&&` splits in two, the second half empty; a lone `&` backgrounds.
      (segment.end === "&" && segment.words.length > 0 && !isAndTail(segments[index + 1])),
  );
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
  /** Below the thread's directory, where it may be another checkout's; null at the directory. */
  readonly directory: string | null;
}

type Replacement = Omit<GhToolUse, "directory">;

const NOTHING_RAN = "Nothing in this command ran; rerun the rest without this call.";

/* The pull request tools default to the thread's branch, so a named target has to be passed on. */
function targetNote(row: GhRow, number: string | undefined): string {
  if (row.args.target !== "pr") return "";
  if (number !== undefined) return ` Pass \`number: ${number}\`.`;
  return row.writes ? " It acts on the thread's branch's pull request." : "";
}

/** `target` has passed `coversTarget`; only its digits reach the reason. */
function denial(row: GhRow, repository: GhRepository, target: string | undefined): Replacement {
  const { host, owner, name } = repository;
  const number = /\d+(?=\/?$)/.exec(target ?? "")?.[0];
  const how = row.how
    .replace("{repo}", `"${owner}/${name}"`)
    .replace("{issueUrl}", `"https://${host}/${owner}/${name}/issues/${number ?? "<number>"}"`);
  return {
    tool: row.tool,
    reason: `Denied: Ahrena Code has a tool for \`gh ${row.command}\`. Call \`mcp__ahrena-code__${row.tool}\` ${how}.${targetNote(row, number)} ${NOTHING_RAN}`,
  };
}

function withoutRedirects(words: ReadonlyArray<string>): ReadonlyArray<string> {
  const kept: Array<string> = [];
  for (let index = 0; index < words.length; index += 1) {
    const redirect = REDIRECT.exec(words[index] ?? "");
    if (redirect === null) kept.push(words[index] ?? "");
    else if (!redirect[3]) index += 1;
  }
  return kept;
}

/** The path of a `gh api` call that only GETs it: any other flag makes this null. */
function apiReadPath(args: ReadonlyArray<string>): string | null {
  const paths: Array<string> = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "-X" || arg === "--method") {
      if (args[++index] !== "GET") return null;
    } else if (!/^(-X=?|--method=)GET$/.test(arg)) {
      if (arg.startsWith("-")) return null;
      paths.push(arg);
    }
  }
  return paths.length === 1 ? (paths[0] ?? null) : null;
}

/* The one `gh api` call a tool replaces: a bare GET of a pull request in this repository. */
function apiUse(args: ReadonlyArray<string>, repository: GhRepository): Replacement | null {
  const path = apiReadPath(args);
  const match = /^\/?repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/.exec(path ?? "");
  if (match === null) return null;
  const [, owner = "", name = "", number] = match;
  // gh fills `{owner}` and `{repo}` from the repository the shell is in.
  const is = (part: string, placeholder: string, actual: string) =>
    part === placeholder || part.toLowerCase() === actual.toLowerCase();
  if (!is(owner, "{owner}", repository.owner) || !is(name, "{repo}", repository.name)) return null;
  return {
    tool: "pull_request_read",
    reason: `Denied: Ahrena Code has a tool for this \`gh api\` read. Call \`mcp__ahrena-code__pull_request_read\` with \`number: ${number}\`, adding \`include\` for body, checks, comments or threads. ${NOTHING_RAN}`,
  };
}

/* What a command opens and closes, so output moved after a group counts for all of it. */
const GROUP_OPENERS: ReadonlySet<string> = new Set(["{", "if", "for", "while", "until", "select"]);
const GROUP_CLOSERS: ReadonlySet<string> = new Set(["}", "fi", "done"]);

interface Group {
  readonly from: number;
  readonly substituted: boolean;
}

const movesOutput = (segment: ShellSegment): boolean =>
  segment.redirectsStdout || segment.end === "|";

/** Structure this scan does not follow: `case`, a function, or `exec >file`. */
function isUnclear(segments: ReadonlyArray<ShellSegment>, index: number): boolean {
  const segment = segments[index];
  const words = commandWords(segment?.words ?? []);
  if (words[0] === "case" || words[0] === "function") return true;
  if (words[0] === "exec" && segment?.redirectsStdout === true) return true;
  const next = segments[index + 1];
  return words.length > 0 && segment?.end === "(" && next?.words.length === 0 && next.end === ")";
}

function openGroups(groups: Array<Group>, segment: ShellSegment, index: number): void {
  for (const word of commandWords(segment.words)) {
    if (GROUP_OPENERS.has(word)) groups.push({ from: index, substituted: false });
    else if (!COMMAND_PREFIXES.has(word)) break;
  }
  if (segment.end !== "(") return;
  // `$(`, `<(` and `>(` hand the output to the command around them.
  const substituted = /[$<>]$/.test(segment.words.at(-1) ?? "");
  groups.push({ from: index + 1, substituted });
}

/**
 * For each segment, whether its output goes anywhere but straight back to the agent: piped,
 * redirected or captured, itself or through a group around it. All true when unsure.
 */
function capturedSegments(segments: ReadonlyArray<ShellSegment>): ReadonlyArray<boolean> {
  const captured = segments.map((segment) => segment.backticked || movesOutput(segment));
  const groups: Array<Group> = [];
  let unclear = false;
  const close = (to: number, after: ShellSegment | undefined) => {
    const group = groups.pop();
    if (group === undefined) unclear = true;
    else if (group.substituted || (after !== undefined && movesOutput(after))) {
      captured.fill(true, group.from, to + 1);
    }
  };
  segments.forEach((segment, index) => {
    unclear ||= isUnclear(segments, index);
    if (GROUP_CLOSERS.has(commandWords(segment.words)[0] ?? "")) close(index, segment);
    openGroups(groups, segment, index);
    if (segment.end === ")") close(index, segments[index + 1]);
  });
  return unclear || groups.length > 0 ? segments.map(() => true) : captured;
}

const isGh = (word: string): boolean => word === "gh" || word.endsWith("/gh");

/* `gh` opening a command inside a word, as in a quoted `$(gh ...)`. */
const QUOTED_GH = /(?:^|[;&|`(\n])[^\S\n]*(?:[^\s;&|`(]*\/)?gh(?:\s|$)/;

/* A `gh` command word anywhere in text a shell may run, as in `bash -c "timeout 5 gh ..."`. */
const RUNS_GH = /(?<![\w.-])gh(?:\s|$)/;
/* Their words are printed, so only a `gh` that would open a command counts. */
const PRINTERS: ReadonlySet<string> = new Set(["echo", "printf"]);

/** Whether a simple command may change GitHub: a `gh` call not known to be a read. */
function mayWrite(simple: ReadonlyArray<string>): boolean {
  const words = programWords(simple);
  if (!isGh(words[0] ?? "")) {
    const quoted = PRINTERS.has(words[0] ?? "") ? QUOTED_GH : RUNS_GH;
    return simple.some((word) => isGh(word) || quoted.test(word));
  }
  const [subcommand, ...args] = withoutRedirects(words.slice(1));
  if (subcommand === "api") return apiReadPath(args) === null;
  return parseGh(words)?.row.writes !== false;
}

/** A read whose output is captured runs: the tool's result could not stand in for it. */
function toolFor(
  simple: ReadonlyArray<string>,
  context: GhCommandContext,
  captured: boolean,
): Replacement | null {
  const words = programWords(simple);
  if (!isGh(words[0] ?? "")) return null;
  const [subcommand, ...args] = withoutRedirects(words.slice(1));
  if (subcommand === "api") return captured ? null : apiUse(args, context.repository);
  const parsed = parseGh(words);
  if (parsed !== null && captured && !parsed.row.writes) return null;
  if (parsed === null || !usable(parsed.row, context.canWrite)) return null;
  const here = parsed.repositories.every((spec) => isRepository(spec, context.repository));
  if (!here || !covers(parsed.row, parsed.call, context.repository)) return null;
  return denial(parsed.row, context.repository, parsed.call.positionals[0]);
}

/**
 * The first `gh` call in a Bash command that an Ahrena Code tool replaces: a write however it is
 * run, a read only when its output returns to the agent. Where writes are not steered, a command
 * that may make one runs whole, so that the write is not lost with the read.
 */
export function findGhApiUse(command: string, context: GhCommandContext): GhToolUse | null {
  if (command.length > MAX_COMMAND_LENGTH || !command.includes("gh")) return null;
  const root = context.threadCwd;
  const shell: ShellState = {
    directory: context.shellCwd ?? root,
    moved: false,
    inside: root === null || context.shellCwd === null || isInside(context.shellCwd, root),
    elsewhere: false,
  };
  const { rest, bodies } = dropHeredocs(command);
  const segments = splitShellSegments(rest);
  if (
    !context.canWrite &&
    (bodies.some((body) => RUNS_GH.test(body)) || segments.some(({ words }) => mayWrite(words)))
  ) {
    return null;
  }
  if (mayNotMove(segments)) return null;
  const captured = capturedSegments(segments);
  for (const [index, { words }] of segments.entries()) {
    trackShell(shell, words, context);
    if (!shell.inside || shell.elsewhere) continue;
    const use = toolFor(words, context, captured[index] === true);
    if (use === null) continue;
    if (root === null) return shell.moved ? null : { ...use, directory: null };
    return { ...use, directory: shell.directory === root ? null : shell.directory };
  }
  return null;
}

/* `pr list` reads as `pull_request_list`, so verbs that name their own tool share one line. */
function ruleLines(canWrite: boolean): ReadonlyArray<string> {
  const lines = new Map<string, { group: string; tool: string; verbs: Array<string> }>();
  for (const row of GH_TOOL_ROWS) {
    if (!usable(row, canWrite)) continue;
    const [group = "", verb = ""] = row.command.split(" ");
    const tool = row.tool === `pull_request_${verb}` ? "pull_request_<verb>" : row.tool;
    const line = lines.get(`${group} ${tool}`) ?? { group, tool, verbs: [] };
    lines.set(`${group} ${tool}`, line);
    line.verbs.push(verb);
  }
  return [...lines.values()].map(({ group, tool, verbs }) => {
    const api = tool === "pull_request_read" ? ", api repos/{owner}/{repo}/pulls/N" : "";
    const [verb = ""] = verbs;
    const named = verbs.length === 1 ? tool.replace("<verb>", verb) : tool;
    return `${group} ${verbs.join("|")}${api}: ${named}`;
  });
}

/** The system prompt's account of the same table, so it never names what the hook lets through. */
export function ghApiGuardRules(canWrite: boolean): string {
  return [
    "Use the Ahrena Code tool, not `gh`:",
    ...ruleLines(canWrite),
    "Other calls and piped, redirected or captured reads run.",
  ].join("\n");
}
