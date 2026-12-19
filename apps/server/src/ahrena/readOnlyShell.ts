// A conservative classifier for a Bash `command` string: true only when every simple command in
// the line is clearly read-only. It is a hand-written tokenizer plus an allow list, not a shell
// parser, so anything it does not understand (an expansion, a redirection, a group, an unknown
// command or flag) is "not read-only". The only caller is the guard of a turn recorded as `answer`.

type Words = ReadonlyArray<string>;

// Characters that start an expansion, a redirection, a group or an escape. A line holding one
// outside single quotes is refused rather than parsed.
const UNSUPPORTED_CHARS = /[\n\r\v\f\\$`<>()]/;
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

// Reads a quoted run starting at `index`; returns the index after the closing quote, or null.
function readQuoted(scan: Scan, command: string, index: number, quote: string): number | null {
  const end = command.indexOf(quote, index + 1);
  if (end === -1) return null;
  const body = command.slice(index + 1, end);
  if (quote === '"' && UNSAFE_IN_DOUBLE_QUOTES.test(body)) return null;
  appendToWord(scan, body);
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

// Consumes the character at `index`; returns the next index, or null when the line is refused.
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

// `--name=value` is judged by `--name`.
const optionName = (arg: string): string => {
  const equals = arg.indexOf("=");
  return arg.startsWith("--") && equals !== -1 ? arg.slice(0, equals) : arg;
};

const isLongOption = (arg: string, names: ReadonlySet<string>): boolean =>
  names.has(optionName(arg));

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

const GH_REPO = new Set(["-R", "--repo"]);

const GH_READS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["issue", new Set(["list", "view"])],
  ["pr", new Set(["list", "view", "checks", "diff"])],
  ["run", new Set(["list", "view"])],
]);

const GH_OPENS_OR_WAITS = new Set(["--web", "--watch"]);
const GH_API_BODY_OPTIONS = new Set(["--field", "--raw-field", "--input"]);

function ghFlagsAreSafe(flags: Words): boolean {
  return !flags.some(
    (arg) => isLongOption(arg, GH_OPENS_OR_WAITS) || (isShortCluster(arg) && /[wW]/.test(arg)),
  );
}

// The HTTP method an api call names, or null when it names none; "" when the value is missing.
function ghApiMethod(args: Words): string | null {
  for (const [index, arg] of args.entries()) {
    if (optionName(arg) === "--method")
      return arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : (args[index + 1] ?? "");
    const short = /^-([A-Za-z]*)X(.*)$/.exec(arg);
    if (short !== null) return short[2] !== "" ? (short[2] ?? "") : (args[index + 1] ?? "");
  }
  return null;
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
  const method = ghApiMethod(args);
  return !body && (method === null || method.toUpperCase() === "GET");
}

function isReadOnlyGh(args: Words): boolean {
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
const GIT_FORBIDDEN_LONG = ["output", "ext-diff", "textconv"];

// Git accepts any unambiguous prefix of a long option, so `--out` is `--output`.
function isForbiddenGitOption(arg: string): boolean {
  if (arg.startsWith("-O")) return true;
  if (!arg.startsWith("--") || arg === "--") return false;
  const name = optionName(arg).slice(2);
  return name !== "" && GIT_FORBIDDEN_LONG.some((forbidden) => forbidden.startsWith(name));
}

function isReadOnlyGit(args: Words): boolean {
  let index = 0;
  while (args[index] === "-C" || args[index] === "--no-pager")
    index += args[index] === "-C" ? 2 : 1;
  const sub = args[index];
  const rest = args.slice(index + 1);
  if (sub === undefined || sub.startsWith("-") || rest.some(isForbiddenGitOption)) return false;
  if (sub === "config") return rest[0] === "--get" || rest[0] === "--get-all";
  return GIT_READS.has(sub);
}

const FIND_WRITES = new Set([
  "-exec",
  "-execdir",
  "-ok",
  "-okdir",
  "-delete",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
]);

// `--pre` and `--hostname-bin` run a program of the caller's choosing.
const RG_RUNS_PROGRAMS = new Set(["--pre", "--pre-glob", "--hostname-bin"]);

const isTailFollow = (arg: string): boolean =>
  arg === "--follow" || optionName(arg) === "--follow" || /^-[A-Za-z]*[fF]/.test(arg);

// Services whose `get-*` operation writes a file, or returns a credential or secret.
const AWS_REFUSED_OPERATIONS = new Set([
  "get-object",
  "get-export",
  "get-sdk",
  "get-job-output",
  "get-secret-value",
  "get-password-data",
  "get-login-password",
  "get-authorization-token",
  "get-session-token",
  "get-federation-token",
  "get-cluster-credentials",
  "get-credentials-for-identity",
]);
const AWS_REFUSED_OPTIONS = new Set([
  "--outfile",
  "--output-file",
  "--out-file",
  "--endpoint-url",
  "--with-decryption",
  "--debug",
]);
const AWS_GLOBAL_VALUED = new Set(["--region", "--profile"]);
const AWS_READ_OPERATION = /^(describe|list|get)-[a-z0-9-]+$/;

function isReadOnlyAws(args: Words): boolean {
  if (args.some((arg) => isLongOption(arg, AWS_REFUSED_OPTIONS))) return false;
  const rest = dropValuedOptions(args, AWS_GLOBAL_VALUED);
  const [service, operation] = rest ?? [];
  if (service === undefined || operation === undefined || service.startsWith("-")) return false;
  return AWS_READ_OPERATION.test(operation) && !AWS_REFUSED_OPERATIONS.has(operation);
}

const always = (): boolean => true;

const COMMANDS: ReadonlyMap<string, (args: Words) => boolean> = new Map([
  ["gh", isReadOnlyGh],
  ["git", isReadOnlyGit],
  ["aws", isReadOnlyAws],
  ["find", (args) => !args.some((arg) => FIND_WRITES.has(arg))],
  ["rg", (args) => !args.some((arg) => isLongOption(arg, RG_RUNS_PROGRAMS))],
  ["tail", (args) => !args.some(isTailFollow)],
  ["ls", always],
  ["cat", always],
  ["head", always],
  ["grep", always],
  ["wc", always],
  ["jq", always],
  ["pwd", always],
  ["echo", always],
]);

function isReadOnlySegment([name, ...args]: Words): boolean {
  return name !== undefined && (COMMANDS.get(name)?.(args) ?? false);
}

export function isReadOnlyShellCommand(command: unknown): boolean {
  if (typeof command !== "string") return false;
  const segments = splitSegments(command);
  return segments !== null && segments.every(isReadOnlySegment);
}
