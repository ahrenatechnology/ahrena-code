// True only when every simple command of a Bash line is read-only: a tokenizer and a closed allow
// list, not a shell parser. Allowed: `gh` and `git` reads, `aws` describe, list and listed gets,
// `pwd`, `echo`, and `ls cat head tail wc grep rg` on paths inside the read roots of `readRoots.ts`
// (secret names refused, links resolved). `find`, a standalone `jq` and every other command are refused.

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

const optionName = (arg: string): string => {
  const equals = arg.indexOf("=");
  return arg.startsWith("--") && equals !== -1 ? arg.slice(0, equals) : arg;
};

const isLongOption = (arg: string, names: ReadonlySet<string>): boolean =>
  names.has(optionName(arg));

// True when `arg` is `--name`, with or without `=value`, and `name` is the whole of one of `names`
// or a prefix of it. getopt_long, argparse and git's parser accept any unambiguous prefix of a long
// option, so a refusal by exact name is not enough for those tools.
function abbreviatesLongOption(arg: string, names: ReadonlyArray<string>): boolean {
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

function ghTargetsOtherHost(args: Words): boolean {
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
function isReadOnlyGhApi(args: Words): boolean {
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

const GIT_READS = new Set(["log", "show", "status", "diff", "ls-files", "rev-parse"]);
// `--no-index` makes `git diff` compare two files anywhere on the disk.
const GIT_FORBIDDEN_LONG = ["--output", "--ext-diff", "--textconv", "--no-index"];

// Git accepts any unambiguous prefix of a long option, so `--out` is `--output`.
function isForbiddenGitOption(arg: string): boolean {
  if (arg.startsWith("-O")) return true;
  return abbreviatesLongOption(arg, GIT_FORBIDDEN_LONG);
}

// `git config` reads only the identity: a remote URL can carry a token. A key is matched whole,
// case-insensitively; `--get-regexp` takes the same literal key, never a pattern, and nothing else
// follows the key.
const GIT_CONFIG_KEY = /^user\.(?:name|email)$/i;
const GIT_CONFIG_GETS = new Set(["--get", "--get-all", "--get-regexp"]);

function isReadOnlyGitConfig(rest: Words): boolean {
  const [flag, key, ...more] = rest;
  return (
    flag !== undefined &&
    GIT_CONFIG_GETS.has(flag) &&
    key !== undefined &&
    more.length === 0 &&
    GIT_CONFIG_KEY.test(key)
  );
}

// `git -C DIR` points git at another directory, so DIR is read like any path and only one `-C` is taken:
// a second, relative to the first, could climb out of where the first was judged. `--git-dir`,
// `--work-tree` and `-c` begin with a dash and are refused as the subcommand.
function readGitDirectory(args: Words, policy: ReadPolicy): number | null {
  let index = 0;
  let directories = 0;
  while (args[index] === "-C" || args[index] === "--no-pager") {
    if (args[index] === "-C") {
      const directory = args[index + 1];
      directories += 1;
      if (directory === undefined || directories > 1 || !policy.canRead(directory)) return null;
      index += 2;
    } else {
      index += 1;
    }
  }
  return index;
}

const isPathLike = (arg: string): boolean =>
  arg.startsWith("/") || arg.startsWith("~") || arg.split("/").includes("..");

// The words of a git read judged by the read roots: all after `--`, every word of `git diff` (git
// compares files anywhere on the disk when a path lies outside the repository), and any other word
// that is absolute, starts with `~` or climbs with `..`. A `REV:path` is judged by name only.
function gitPathOperands(sub: string, rest: Words): ReadonlyArray<string> {
  const operands: Array<string> = [];
  let afterDashes = false;
  for (const arg of rest) {
    if (!afterDashes && arg === "--") afterDashes = true;
    else if (afterDashes) operands.push(arg);
    else if (arg.startsWith("-")) continue;
    else if (arg.includes(":") && !/^[/~.]/.test(arg)) continue;
    else if (sub === "diff" || isPathLike(arg)) operands.push(arg);
  }
  return operands;
}

// A path read relative to a `-C` directory cannot be judged against the working directory, so it may
// not climb.
const climbsOutOfDirectory = (operand: string, directoryGiven: boolean): boolean =>
  directoryGiven && operand.split("/").includes("..");

function isReadOnlyGit(args: Words, policy: ReadPolicy): boolean {
  const index = readGitDirectory(args, policy);
  if (index === null) return false;
  const sub = args[index];
  const rest = args.slice(index + 1);
  if (sub === undefined || sub.startsWith("-") || rest.some(isForbiddenGitOption)) return false;
  if (sub === "config") return isReadOnlyGitConfig(rest);
  if (!GIT_READS.has(sub)) return false;
  // A revision with a path (`HEAD:.env`) and a pathspec are judged by name.
  if (rest.some((arg) => !arg.startsWith("-") && namesSecret(arg))) return false;
  const directoryGiven = args.slice(0, index).includes("-C");
  return gitPathOperands(sub, rest).every(
    (operand) => !climbsOutOfDirectory(operand, directoryGiven) && policy.canRead(operand),
  );
}

// Operations whose name carries a word that marks a credential or a secret.
const AWS_REFUSED_SEGMENTS = new Set([
  "token",
  "credential",
  "credentials",
  "password",
  "secret",
  "login",
  "access",
  "key",
  "keys",
]);

// The only `get-` operations accepted, each as `service operation`. Any other `get-` is refused:
// many of them stream an output file or return a presigned URL. Every `describe-` and `list-`
// operation is accepted unless its name is refused above.
export const AWS_READ_ONLY_GETS: ReadonlyArray<string> = [
  "sts get-caller-identity",
  "logs get-log-events",
  "logs get-query-results",
  "cloudwatch get-metric-data",
  "cloudwatch get-metric-statistics",
  "s3api get-bucket-location",
  "iam get-account-summary",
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
const AWS_DESCRIBE_OR_LIST = /^(describe|list)-[a-z0-9-]+$/;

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

function isReadOnlyAwsOperation(call: AwsCall): boolean {
  const { service, operation } = call;
  if (operation.split("-").some((segment) => AWS_REFUSED_SEGMENTS.has(segment))) return false;
  return (
    AWS_DESCRIBE_OR_LIST.test(operation) || AWS_READ_ONLY_GETS.includes(`${service} ${operation}`)
  );
}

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
