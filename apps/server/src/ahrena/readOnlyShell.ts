// Bash lines in two readings: `isReadOnlyShellCommand`, a closed allow list, and
// `parseShellCommands`, the commands of any line, for `answerShell.ts`. The first allows `gh` reads,
// `git log show status diff`, listed `aws` calls, `pwd`, `echo`, `ls cat head tail wc` inside the
// checkout (no secret names or `.git`); `grep`, `find`, a standalone `jq` and the rest are refused.

import { FILE_COMMANDS } from "./readOnlyFileCommands.ts";
import { makeReadPolicy, namesSecret, type ReadPolicy, type ReadRootOptions } from "./readRoots.ts";

export type ReadOnlyShellOptions = ReadRootOptions;

type Words = ReadonlyArray<string>;

// Characters that start an expansion, a redirection, a group, an escape, or a brace or glob
// expansion. A line holding one outside quotes is refused rather than parsed.
const UNSUPPORTED_CHARS = /[\n\r\v\f\\$`<>(){}*?[]/;
const UNSAFE_IN_DOUBLE_QUOTES = /[\\$`]/;

interface Scan {
  readonly segments: Array<Words>;
  words: Array<string>;
  word: string | null;
}

function endWord(scan: Scan): void {
  if (scan.word === null) return;
  scan.words.push(scan.word);
  scan.word = null;
}

// Ends the current simple command; an empty one (`ls ;`, `; ls`, `ls &&`) is not a command.
function endSegment(scan: Scan): boolean {
  endWord(scan);
  if (scan.words.length === 0) return false;
  scan.segments.push(scan.words);
  scan.words = [];
  return true;
}

function appendToWord(scan: Scan, text: string): void {
  scan.word = (scan.word ?? "") + text;
}

function readQuoted(scan: Scan, command: string, index: number, quote: string): number | null {
  const end = command.indexOf(quote, index + 1);
  if (end === -1) return null;
  const body = command.slice(index + 1, end);
  if (quote === '"' && UNSAFE_IN_DOUBLE_QUOTES.test(body)) return null;
  // A quoted `~` is a file name, not the home: written `./~` it names the same file with no tilde.
  // A quote after an unquoted `~` leaves the shell's tilde rules to the shell, so the line is refused.
  if (scan.word?.startsWith("~") === true) return null;
  appendToWord(scan, scan.word === null && body.startsWith("~") ? `./${body}` : body);
  return end + 1;
}

// Reads a separator (`;`, `|`, `||`, `&&`) at `index`; returns the next index, or null when the
// separator is a background `&`, a `|&`, or leaves an empty command.
function readSeparator(scan: Scan, command: string, index: number): number | null {
  const ch = command.charAt(index);
  const next = command.charAt(index + 1);
  let width = 1;
  if (ch === "&" && next !== "&") return null;
  if (ch === "|" && next === "&") return null;
  if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) width = 2;
  return endSegment(scan) ? index + width : null;
}

function step(scan: Scan, command: string, index: number): number | null {
  const ch = command.charAt(index);
  if (ch === " " || ch === "\t") {
    endWord(scan);
    return index + 1;
  }
  if (ch === "'" || ch === '"') return readQuoted(scan, command, index, ch);
  if (ch === ";" || ch === "|" || ch === "&") return readSeparator(scan, command, index);
  if (UNSUPPORTED_CHARS.test(ch) || (ch === "#" && scan.word === null)) return null;
  appendToWord(scan, ch);
  return index + 1;
}

function splitSegments(command: string): ReadonlyArray<Words> | null {
  const scan: Scan = { segments: [], words: [], word: null };
  let index: number | null = 0;
  while (index !== null && index < command.length) index = step(scan, command, index);
  return index !== null && endSegment(scan) ? scan.segments : null;
}

export interface ShellWord {
  readonly text: string;
  // The shell computes it: a variable, a substitution, a glob or a brace expansion.
  readonly dynamic: boolean;
  readonly substituted: boolean;
  // Expanded outside quotes, so it may become any number of words.
  readonly splits?: boolean;
}

export interface ShellCommand {
  readonly words: ReadonlyArray<ShellWord>;
  // Standard input comes from a pipe, a file or a here-document.
  readonly fed: boolean;
  readonly redirects: ReadonlyArray<string>;
  // The redirect targets that are written to.
  readonly writes: ReadonlyArray<string>;
}

interface Heredoc {
  readonly end: string;
  readonly literal: boolean;
  readonly stripTabs: boolean;
}

interface Lenient {
  readonly text: string;
  readonly depth: number;
  readonly out: Array<ShellCommand>;
  words: Array<ShellWord>;
  redirects: Array<string>;
  writes: Array<string>;
  word: { text: string; dynamic: boolean; substituted: boolean; splits: boolean } | null;
  redirecting: "read" | "write" | null;
  fed: boolean;
  heredocs: Array<Heredoc>;
}

const MAX_NESTING = 20;

function grow(state: Lenient, text: string, dynamic = false): void {
  state.word ??= { text: "", dynamic: false, substituted: false, splits: false };
  state.word.text += text;
  state.word.dynamic ||= dynamic;
}

function closeWord(state: Lenient): void {
  const word = state.word;
  if (word === null) return;
  state.word = null;
  if (state.redirecting === null) state.words.push(word);
  else state.redirects.push(word.text);
  if (state.redirecting === "write") state.writes.push(word.text);
  state.redirecting = null;
}

function closeCommand(state: Lenient, pipes = false): void {
  closeWord(state);
  if (state.words.length > 0 || state.redirects.length > 0)
    state.out.push({
      words: state.words,
      fed: state.fed,
      redirects: state.redirects,
      writes: state.writes,
    });
  state.words = [];
  state.redirects = [];
  state.writes = [];
  state.redirecting = null;
  state.fed = pipes;
}

// A substitution, a subshell or a process substitution: its commands are judged like any other.
function nested(state: Lenient, start: number, closer: ")" | "`"): number | null {
  return scanCommands(state.text, start, closer, state.out, state.depth + 1);
}

function substitution(state: Lenient, start: number, closer: ")" | "`"): number | null {
  const end = nested(state, start, closer);
  if (end === null) return null;
  grow(state, "$()", true);
  if (state.word !== null) state.word.substituted = true;
  return end;
}

// A `$` or a backtick, quoted or not: what it expands to is not known here.
function expansion(state: Lenient, index: number): number | null {
  if (state.text.charAt(index) === "`") return substitution(state, index + 1, "`");
  if (state.text.charAt(index + 1) === "(") return substitution(state, index + 2, ")");
  grow(state, "$", true);
  return index + 1;
}

function doubleQuoted(state: Lenient, start: number): number | null {
  grow(state, "");
  let index: number | null = start;
  while (index !== null && index < state.text.length) {
    const ch: string = state.text.charAt(index);
    const next: string = state.text.charAt(index + 1);
    if (ch === '"') return index + 1;
    if (ch === "\\" && next !== "" && '$`"\\\n'.includes(next)) {
      if (next !== "\n") grow(state, next);
      index += 2;
    } else if (ch === "$" || ch === "`") {
      index = expansion(state, index);
    } else {
      grow(state, ch);
      index += 1;
    }
  }
  return null;
}

// The bodies that follow this line. Only an unquoted end word lets a body run a substitution.
function heredocBodies(state: Lenient, start: number): number | null {
  let index = start;
  for (const heredoc of state.heredocs.splice(0)) {
    const body: Array<string> = [];
    while (index < state.text.length) {
      const found = state.text.indexOf("\n", index);
      const stop = found === -1 ? state.text.length : found;
      const line = state.text.slice(index, stop);
      index = stop + 1;
      if ((heredoc.stripTabs ? line.replace(/^\t+/, "") : line) === heredoc.end) break;
      body.push(line);
    }
    if (heredoc.literal) continue;
    const text = body.join("\n");
    for (const match of text.matchAll(/\$\(|`/g)) {
      const closer = match[0] === "`" ? "`" : ")";
      const at = match.index + match[0].length;
      if (scanCommands(text, at, closer, state.out, state.depth + 1) === null) return null;
    }
  }
  return index;
}

// The end word of a here-document, its quotes removed as the shell removes them. Null when it holds
// an expansion or does not close, so the line cannot be read.
function heredocEnd(text: string) {
  const [opening = "", dash = ""] = /^<<(-?)[ \t]*/.exec(text) ?? [];
  let index = opening.length;
  let end = "";
  let literal = false;
  while (index < text.length && !/[\s;&|<>()]/.test(text.charAt(index))) {
    const ch = text.charAt(index);
    if (ch === "$" || ch === "`") return null;
    if (ch === "'" || ch === '"') {
      const close = text.indexOf(ch, index + 1);
      const body = text.slice(index + 1, close);
      if (close === -1 || /\n/.test(body) || (ch === '"' && /[\\$`]/.test(body))) return null;
      end += body;
      index = close + 1;
      literal = true;
    } else if (ch === "\\") {
      end += text.charAt(index + 1);
      index += 2;
      literal = true;
    } else {
      end += ch;
      index += 1;
    }
  }
  if (end === "" && !literal) return null;
  return { end, literal, stripTabs: dash === "-", length: index };
}

function redirection(state: Lenient, index: number): number | null {
  const rest = state.text.slice(index);
  if (/^[<>]\(/.test(rest)) return substitution(state, index + 2, ")");
  // A number joined to the operator is a file descriptor, not an argument.
  if (state.word !== null && /^\d+$/.test(state.word.text)) state.word = null;
  closeWord(state);
  if (rest.startsWith("<<") && !rest.startsWith("<<<")) {
    const found = heredocEnd(rest);
    if (found === null) return null;
    const { length, ...heredoc } = found;
    state.heredocs.push(heredoc);
    state.fed = true;
    return index + length;
  }
  const [operator] = /^(?:<<<|<>|<&|>>|>&|>\||&>>|&>|<|>)/.exec(rest) ?? [""];
  if (operator.startsWith("<")) state.fed = true;
  const descriptor = operator.endsWith("&") ? /^(?:\d+|-)/.exec(rest.slice(operator.length)) : null;
  if (descriptor !== null) return index + operator.length + descriptor[0].length;
  state.redirecting = operator.startsWith("<") && operator !== "<>" ? "read" : "write";
  return index + operator.length;
}

function lenientStep(state: Lenient, index: number): number | null {
  const ch = state.text.charAt(index);
  const next = state.text.charAt(index + 1);
  if (ch === " " || ch === "\t" || ch === "\r") {
    closeWord(state);
    return index + 1;
  }
  if (ch === "\n") {
    closeCommand(state);
    return heredocBodies(state, index + 1);
  }
  if (ch === "\\") {
    if (next !== "\n") grow(state, next);
    return index + 2;
  }
  if (ch === "'") {
    const end = state.text.indexOf("'", index + 1);
    if (end === -1) return null;
    grow(state, state.text.slice(index + 1, end));
    return end + 1;
  }
  if (ch === '"') return doubleQuoted(state, index + 1);
  if (ch === "$" || ch === "`") {
    const end = expansion(state, index);
    if (state.word !== null) state.word.splits = true;
    return end;
  }
  if (ch === "<" || ch === ">" || (ch === "&" && next === ">")) return redirection(state, index);
  if (ch === ";" || ch === "&" || ch === "|") {
    const doubled = next === ch;
    closeCommand(state, ch === "|" && !doubled);
    return index + (doubled || (ch === "|" && next === "&") ? 2 : 1);
  }
  if (ch === "(") {
    closeCommand(state, state.fed);
    return nested(state, index + 1, ")");
  }
  // A `)` nobody opened ends a `case` pattern.
  if (ch === ")") {
    closeCommand(state);
    return index + 1;
  }
  if (ch === "#" && state.word === null) {
    const end = state.text.indexOf("\n", index);
    return end === -1 ? state.text.length : end;
  }
  const expands =
    ch === "*" ||
    ch === "?" ||
    (ch === "[" && state.word !== null) ||
    (ch === "{" && !/^[\s}]?$/.test(next));
  grow(state, ch, expands);
  if (ch === "{" && expands && state.word !== null) state.word.splits = true;
  return index + 1;
}

function scanCommands(
  text: string,
  start: number,
  closer: ")" | "`" | null,
  out: Array<ShellCommand>,
  depth: number,
): number | null {
  if (depth > MAX_NESTING) return null;
  const state: Lenient = {
    text,
    depth,
    out,
    words: [],
    redirects: [],
    writes: [],
    word: null,
    redirecting: null,
    fed: false,
    heredocs: [],
  };
  let index: number | null = start;
  while (index !== null && index < text.length) {
    if (text.charAt(index) === closer) {
      closeCommand(state);
      return index + 1;
    }
    index = lenientStep(state, index);
  }
  if (index === null || closer !== null) return null;
  closeCommand(state);
  return index;
}

/**
 * Every simple command a shell line would run, those inside substitutions and subshells included,
 * for a judgement that accepts what it cannot prove harmless. Null when the line cannot be read.
 */
export function parseShellCommands(line: string): ReadonlyArray<ShellCommand> | null {
  const out: Array<ShellCommand> = [];
  return scanCommands(line, 0, null, out, 0) === null ? null : out;
}

const optionName = (arg: string): string => {
  const equals = arg.indexOf("=");
  return arg.startsWith("--") && equals !== -1 ? arg.slice(0, equals) : arg;
};

const isLongOption = (arg: string, names: ReadonlySet<string>): boolean =>
  names.has(optionName(arg));

// True when `arg` is `--name`, with or without `=value`, and `name` is the whole of one of `names`
// or a prefix of it. getopt_long, argparse and git's parser accept any unambiguous prefix of a long
// option, so a refusal by exact name is not enough for those tools.
export function abbreviatesLongOption(arg: string, names: ReadonlyArray<string>): boolean {
  if (!arg.startsWith("--")) return false;
  const name = optionName(arg).slice(2);
  return name !== "" && names.some((full) => full.slice(2).startsWith(name));
}

// A short-flag cluster such as `-fw`, but not a value such as `-label:wip`.
const isShortCluster = (arg: string): boolean => /^-[A-Za-z]+$/.test(arg);

// Removes each option of `valued` with the word that follows it (and its `--name=value` form);
// null when such an option is last and has no value.
function dropValuedOptions(args: Words, valued: ReadonlySet<string>): ReadonlyArray<string> | null {
  const rest: Array<string> = [];
  let index = 0;
  while (index < args.length) {
    const arg = args[index] ?? "";
    index += 1;
    if (valued.has(arg)) {
      if (index >= args.length) return null;
      index += 1;
    } else if (!(arg.includes("=") && valued.has(optionName(arg)))) {
      rest.push(arg);
    }
  }
  return rest;
}

// A jq filter reads the process environment through `env` or `ENV` (`$ENV`, `$ ENV`, `$#c`-newline-`ENV`
// all lex as the same variable), and loads a module file through `include` or `import`; a field
// such as `.env` or `.ENV` is none of these.
const JQ_UNSAFE_FILTER = /(?<![.\w])(?:ENV|env|include|import)\b/;

const GH_REPO = new Set(["-R", "--repo"]);

const GH_READS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["issue", new Set(["list", "view"])],
  ["pr", new Set(["list", "view", "checks", "diff"])],
  ["run", new Set(["list", "view"])],
]);

const GH_OPENS_OR_WAITS = new Set(["--web", "--watch"]);
const GH_REPO_VALUE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GH_API_BODY_OPTIONS = new Set(["--field", "--raw-field", "--input"]);

// `--hostname` and `HOST/OWNER/REPO` send the request, and the token, to another host; so does an
// absolute URL as an endpoint.
function repoValueAt(args: Words, index: number): string | undefined {
  const arg = args[index] ?? "";
  if (arg === "-R" || arg === "--repo") return args[index + 1];
  if (/^-R./.test(arg)) return arg.slice(2);
  return optionName(arg) === "--repo" ? arg.slice(arg.indexOf("=") + 1) : undefined;
}

export function ghTargetsOtherHost(args: Words): boolean {
  return args.some((arg, index) => {
    if (arg.startsWith("--host") || arg.includes("://")) return true;
    const repo = repoValueAt(args, index);
    return repo !== undefined && !GH_REPO_VALUE.test(repo);
  });
}

function ghFlagsAreSafe(flags: Words): boolean {
  return !flags.some(
    (arg) => isLongOption(arg, GH_OPENS_OR_WAITS) || (isShortCluster(arg) && /[wW]/.test(arg)),
  );
}

// Every method the line sets, in every spelling: gh keeps the last one, so each must be a GET.
function ghApiMethods(args: Words): ReadonlyArray<string> {
  const methods: Array<string> = [];
  for (const [index, arg] of args.entries()) {
    const short = /^-([A-Za-z]*)X(.*)$/.exec(arg);
    if (abbreviatesLongOption(arg, ["--method"]))
      methods.push(arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : (args[index + 1] ?? ""));
    else if (short !== null)
      methods.push(short[2] !== "" ? (short[2] ?? "") : (args[index + 1] ?? ""));
  }
  return methods;
}

// `gh api` is a GET unless a method, a field or an input body says otherwise. GraphQL goes over
// POST and may carry a mutation, so it is not a read here.
export function isReadOnlyGhApi(args: Words): boolean {
  if (args.some((arg) => arg === "graphql")) return false;
  if (!ghFlagsAreSafe(args)) return false;
  const body = args.some(
    (arg) =>
      isLongOption(arg, GH_API_BODY_OPTIONS) ||
      (arg.startsWith("-") && /^-[A-Za-z]*[fF]/.test(arg)),
  );
  return !body && ghApiMethods(args).every((method) => method.toUpperCase() === "GET");
}

// Every jq filter the line passes to gh: `--jq F`, `--jq=F`, `-q F`, `-qF`, and `-q` at the end of a
// short cluster. gh runs the filter in-process, so `--jq env` prints the process environment.
function ghJqFilters(args: Words): ReadonlyArray<string> {
  const filters: Array<string> = [];
  for (const [index, arg] of args.entries()) {
    const short = /^-[A-Za-z]*q(.*)$/.exec(arg);
    if (arg === "--jq") filters.push(args[index + 1] ?? "");
    else if (arg.startsWith("--jq=")) filters.push(arg.slice("--jq=".length));
    else if (short !== null)
      filters.push(short[1] === "" ? (args[index + 1] ?? "") : (short[1] ?? ""));
  }
  return filters;
}

function isReadOnlyGh(args: Words): boolean {
  if (ghTargetsOtherHost(args)) return false;
  if (ghJqFilters(args).some((filter) => JQ_UNSAFE_FILTER.test(filter))) return false;
  const rest = dropValuedOptions(
    args.filter((arg) => !/^-R./.test(arg)),
    GH_REPO,
  );
  if (rest === null) return false;
  const [group, action, ...flags] = rest;
  if (group === "api") return isReadOnlyGhApi(rest.slice(1));
  if (group === undefined || action === undefined) return false;
  return (GH_READS.get(group)?.has(action) ?? false) && ghFlagsAreSafe(flags);
}

const GIT_READS = new Set(["log", "show", "status", "diff"]);
// `--no-index` makes `git diff` compare two files anywhere on the disk.
const GIT_FORBIDDEN_LONG = ["--output", "--ext-diff", "--textconv", "--no-index"];

// Git accepts any unambiguous prefix of a long option, so `--out` is `--output`.
function isForbiddenGitOption(arg: string): boolean {
  if (arg.startsWith("-O")) return true;
  return abbreviatesLongOption(arg, GIT_FORBIDDEN_LONG);
}

interface GitStart {
  // Where the subcommand is.
  readonly index: number;
  // The `-C` directory, which git reads relative operands in; null when none is given.
  readonly directory: string | null;
}

// `git -C DIR` points git at another directory, so DIR is read like any path and only one `-C` is taken:
// a second, relative to the first, could climb out of where the first was judged. `--git-dir`,
// `--work-tree` and `-c` begin with a dash and are refused as the subcommand.
function readGitStart(args: Words, policy: ReadPolicy): GitStart | null {
  let index = 0;
  let directory: string | null = null;
  while (args[index] === "-C" || args[index] === "--no-pager") {
    if (args[index] === "-C") {
      const given = args[index + 1];
      if (given === undefined || directory !== null || !policy.canRead(given)) return null;
      directory = given;
      index += 2;
    } else {
      index += 1;
    }
  }
  return { index, directory };
}

// The words of a git read that name a path: every word after `--`, and every other word that is not
// an option. A revision (`HEAD~1`, `main..HEAD`) is such a word and names a file that does not exist,
// which the read roots accept; a `REV:path` reads the object database and is judged by name only.
function gitPathOperands(rest: Words): ReadonlyArray<string> {
  const operands: Array<string> = [];
  let afterDashes = false;
  for (const arg of rest) {
    if (!afterDashes && arg === "--") afterDashes = true;
    else if (afterDashes) operands.push(arg);
    else if (arg.startsWith("-")) continue;
    else if (arg.includes(":") && !/^[/~.]/.test(arg)) continue;
    else operands.push(arg);
  }
  return operands;
}

// Where git reads an operand: a relative one below the `-C` directory, any other as written. Judging
// it against the working directory instead would miss a link inside the `-C` directory that leaves it.
function gitOperandPath(operand: string, directory: string | null): string {
  if (directory === null || operand.startsWith("/") || operand.startsWith("~")) return operand;
  return `${directory}/${operand}`;
}

// Every operand, and the `-C` directory, must resolve inside the checkout: `git diff` compares two
// paths as files, with no repository, when one lies outside the work tree, so a single path outside
// it is enough to read any file the process can.
function isReadOnlyGit(args: Words, policy: ReadPolicy): boolean {
  if (!policy.readsCwd) return false;
  const start = readGitStart(args, policy);
  if (start === null) return false;
  const sub = args[start.index];
  const rest = args.slice(start.index + 1);
  if (sub === undefined || sub.startsWith("-") || rest.some(isForbiddenGitOption)) return false;
  if (!GIT_READS.has(sub)) return false;
  // A revision with a path (`HEAD:.env`) and a pathspec are judged by name.
  if (rest.some((arg) => !arg.startsWith("-") && namesSecret(arg))) return false;
  return gitPathOperands(rest).every((operand) =>
    policy.canRead(gitOperandPath(operand, start.directory)),
  );
}

// Every `describe-` and `list-` operation accepted, as `service operation`: a closed list, since a
// name does not say what an operation returns. None returns a secret, user data or an environment.
export const AWS_READ_ONLY_LISTS: ReadonlyArray<string> = [
  "ec2 describe-instances",
  "ec2 describe-instance-status",
  "ec2 describe-vpcs",
  "ec2 describe-subnets",
  "ec2 describe-security-groups",
  "ec2 describe-route-tables",
  "ec2 describe-network-interfaces",
  "ec2 describe-volumes",
  "ec2 describe-images",
  "ec2 describe-regions",
  "ec2 describe-availability-zones",
  "ecs list-clusters",
  "ecs list-services",
  "ecs list-tasks",
  "ecs describe-clusters",
  "ecs describe-services",
  "logs describe-log-groups",
  "logs describe-log-streams",
  "s3api list-buckets",
  "s3api list-objects-v2",
  "iam list-roles",
  "iam list-users",
  "iam list-groups",
  "iam list-policies",
  "iam list-attached-role-policies",
  "iam list-account-aliases",
  "rds describe-db-instances",
  "rds describe-db-clusters",
  "cloudformation list-stacks",
  "cloudformation list-stack-resources",
  "cloudwatch describe-alarms",
  "cloudwatch list-metrics",
  "cloudwatch list-dashboards",
  "elbv2 describe-load-balancers",
  "elbv2 describe-target-groups",
  "elbv2 describe-target-health",
  "eks list-clusters",
  "eks describe-cluster",
  "ecr describe-repositories",
  "dynamodb list-tables",
  "dynamodb describe-table",
  "route53 list-hosted-zones",
  "sqs list-queues",
  "sns list-topics",
  "cognito-idp list-user-pools",
];

// The only `get-` operations accepted. Any other `get-` is refused: many of them stream an output
// file or return a presigned URL.
export const AWS_READ_ONLY_GETS: ReadonlyArray<string> = [
  "sts get-caller-identity",
  "logs get-log-events",
  "logs get-query-results",
  "cloudwatch get-metric-data",
  "cloudwatch get-metric-statistics",
  "s3api get-bucket-location",
  "iam get-account-summary",
];

export const AWS_READ_ONLY_OPERATIONS: ReadonlyArray<string> = [
  ...AWS_READ_ONLY_LISTS,
  ...AWS_READ_ONLY_GETS,
];

const AWS_REFUSED_OPTIONS = new Set([
  "--outfile",
  "--output-file",
  "--out-file",
  "--endpoint-url",
  "--with-decryption",
  "--debug",
  // Both can carry `WithDecryption: true`, `file://` forms included.
  "--cli-input-json",
  "--cli-input-yaml",
]);
const AWS_FLAGS_WITHOUT_VALUE = new Set([
  "--no-paginate",
  "--no-sign-request",
  "--no-cli-pager",
  "--no-verify-ssl",
  "--no-cli-auto-prompt",
  "--cli-auto-prompt",
]);
// Global options of the AWS CLI that are not refused. Their names are whole words, so `--output`
// is not read as an abbreviation of `--output-file`.
const AWS_VALUED_GLOBAL_OPTIONS = new Set([
  "--output",
  "--query",
  "--region",
  "--profile",
  "--color",
  "--cli-read-timeout",
  "--cli-connect-timeout",
]);
const AWS_GLOBAL_OPTIONS = new Set([...AWS_FLAGS_WITHOUT_VALUE, ...AWS_VALUED_GLOBAL_OPTIONS]);

interface AwsCall {
  readonly service: string;
  readonly operation: string;
}

// Skips the global options that may precede the service; null for any other option, since an
// unknown option's arity would decide which word the CLI reads as the operation.
function skipAwsGlobals(args: Words): number | null {
  let index = 0;
  while ((args[index] ?? "").startsWith("-")) {
    const name = optionName(args[index] ?? "");
    if (!AWS_GLOBAL_OPTIONS.has(name)) return null;
    const hasValue = AWS_VALUED_GLOBAL_OPTIONS.has(name) && !(args[index] ?? "").includes("=");
    index += hasValue ? 2 : 1;
  }
  return index;
}

// `aws [global options] <service> <operation> [--option value]...`. After the operation every
// word must be an option or the value of one: a bare word is an output file, so it is refused.
// A word that follows an option is taken as its value, and null means the line has another shape.
function parseAwsCall(args: Words): AwsCall | null {
  const start = skipAwsGlobals(args);
  if (start === null) return null;
  const service = args[start];
  const operation = args[start + 1];
  if (service === undefined || operation === undefined) return null;
  if (service.startsWith("-") || operation.startsWith("-")) return null;
  const options = args.slice(start + 2);
  let takesValue = false;
  for (const arg of options) {
    if (arg.startsWith("--")) {
      const name = optionName(arg);
      if (
        !AWS_FLAGS_WITHOUT_VALUE.has(name) &&
        abbreviatesLongOption(arg, [...AWS_FLAGS_WITHOUT_VALUE])
      )
        return null;
      takesValue = !arg.includes("=") && !AWS_FLAGS_WITHOUT_VALUE.has(arg);
    } else if (takesValue) {
      takesValue = false;
    } else {
      return null;
    }
  }
  return { service, operation };
}

const isRefusedAwsOption = (arg: string): boolean =>
  !AWS_GLOBAL_OPTIONS.has(optionName(arg)) && abbreviatesLongOption(arg, [...AWS_REFUSED_OPTIONS]);

const isReadOnlyAwsOperation = ({ service, operation }: AwsCall): boolean =>
  AWS_READ_ONLY_OPERATIONS.includes(`${service} ${operation}`);

// A `file://` or `fileb://` value, alone or after `--option=`, reads a local file into the request.
const AWS_LOCAL_FILE_VALUE = /^(?:--[^=]*=)?fileb?:\/\//;

function isReadOnlyAws(args: Words): boolean {
  if (args.some((arg) => AWS_LOCAL_FILE_VALUE.test(arg))) return false;
  if (args.some(isRefusedAwsOption)) return false;
  const call = parseAwsCall(args);
  return call !== null && isReadOnlyAwsOperation(call);
}

const always = (): boolean => true;

type Checker = (args: Words, policy: ReadPolicy) => boolean;

// A command not listed is refused: `env`, `printenv`, `export`, `set` print the environment; `awk`,
// `sed`, interpreters and `jq` run a program; `find` reads outside the roots. `pwd` and `echo` read
// no file, and the tokenizer refuses every expansion they could print.
const COMMANDS: ReadonlyMap<string, Checker> = new Map([
  ["gh", isReadOnlyGh],
  ["git", isReadOnlyGit],
  ["aws", isReadOnlyAws],
  ["pwd", always],
  ["echo", always],
  ...FILE_COMMANDS,
]);

// The path as its segments, with `.` and empty segments dropped and `..` folded into its parent.
function pathSegments(word: string): ReadonlyArray<string> {
  const segments: Array<string> = [];
  for (const part of word.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && segments.length > 0 && segments.at(-1) !== "..") segments.pop();
    else segments.push(part);
  }
  return segments;
}

// Any path through `/proc` holds a process environment, memory map or descriptor, and `/dev/fd/N` or
// `/dev/stdin` is a way to feed a filter or a program from the pipe. A word with a `proc` segment or a
// `dev` segment followed by `fd` or `stdin` is refused for every command, whichever reader opens it.
function namesSpecialFile(word: string): boolean {
  if (!word.includes("/")) return false;
  if (word.split("/").includes("proc")) return true;
  const segments = pathSegments(word);
  return segments.some(
    (segment, index) =>
      segment === "dev" && (segments[index + 1] === "fd" || segments[index + 1] === "stdin"),
  );
}

function isReadOnlySegment([name, ...args]: Words, policy: ReadPolicy): boolean {
  if (name === undefined || args.some(namesSpecialFile)) return false;
  return COMMANDS.get(name)?.(args, policy) ?? false;
}

export function isReadOnlyShellCommand(
  command: unknown,
  options: ReadOnlyShellOptions = {},
): boolean {
  if (typeof command !== "string") return false;
  const segments = splitSegments(command);
  if (segments === null) return false;
  const policy = makeReadPolicy(options);
  return segments.every((segment) => isReadOnlySegment(segment, policy));
}

// `sh|bash|zsh` at an absolute or bare path, then `-c` or `-lc`: the shape Codex records for a
// command it ran. The rest must be quoted pieces only.
const SHELL_INVOCATION = /^(?:\/(?:[\w.-]+\/)*)?(?:sh|bash|zsh)\s+-l?c\s+/u;

// Reads the quoted pieces that make up the script, `"a "'b'" c"` being one word. Nothing may sit
// outside a quote, and a double-quoted piece may hold no escape or expansion.
function readQuotedPieces(text: string): string | null {
  let script = "";
  let index = 0;
  while (index < text.length) {
    const quote = text.charAt(index);
    const end = quote === "'" || quote === '"' ? text.indexOf(quote, index + 1) : -1;
    if (end === -1) return null;
    const body = text.slice(index + 1, end);
    if (quote === '"' && UNSAFE_IN_DOUBLE_QUOTES.test(body)) return null;
    script += body;
    index = end + 1;
  }
  return script === "" ? null : script;
}

// The script of `<shell> -lc <quoted script>` with nothing after it, or null for any other shape.
export function unwrapShellInvocation(command: unknown): string | null {
  if (typeof command !== "string") return null;
  const wrapper = SHELL_INVOCATION.exec(command);
  return wrapper === null ? null : readQuotedPieces(command.slice(wrapper[0].length).trimEnd());
}
