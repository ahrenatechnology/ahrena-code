// True only when every simple command of a Bash line is clearly read-only: a tokenizer plus an
// allow list, not a shell parser. Outside quotes it refuses substitution, redirection, groups,
// escapes, and brace or glob characters. Callers: the `answer` guard and `isAutoSpecialistAction`.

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

function isReadOnlyGh(args: Words): boolean {
  if (ghTargetsOtherHost(args)) return false;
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
const GIT_FORBIDDEN_LONG = ["--output", "--ext-diff", "--textconv"];

// Git accepts any unambiguous prefix of a long option, so `--out` is `--output`.
function isForbiddenGitOption(arg: string): boolean {
  if (arg.startsWith("-O")) return true;
  return abbreviatesLongOption(arg, GIT_FORBIDDEN_LONG);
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

// GNU tail accepts `--f` and `--fo=name` for `--follow`; `-F` is `--follow=name --retry`.
const TAIL_FOLLOW_LONG = ["--follow", "--retry"];
const isTailFollow = (arg: string): boolean =>
  abbreviatesLongOption(arg, TAIL_FOLLOW_LONG) || /^-[A-Za-z]*[fF]/.test(arg);

// Operations that write a file or return a credential are named by a word of the operation.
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
const AWS_REFUSED_OPERATIONS = new Set([
  "get-object",
  "get-export",
  "get-sdk",
  "get-job-output",
  "get-password-data",
  "get-media",
  "get-media-for-fragment-list",
  "get-clip",
  // The only describe, list or get operation that streams an output file and has a boolean
  // parameter, so `--image-mask out` would pass `out` off as that option's value.
  "get-tile",
]);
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
const AWS_GLOBAL_OPTIONS = new Set([
  ...AWS_FLAGS_WITHOUT_VALUE,
  "--output",
  "--query",
  "--region",
  "--profile",
  "--color",
  "--cli-read-timeout",
  "--cli-connect-timeout",
]);
const AWS_READ_OPERATION = /^(describe|list|get)-[a-z0-9-]+$/;

// The words that are not options or option values. Assumes each `--option` takes a value and an
// output file is positional, so more than service and operation is refused. A boolean parameter
// breaks that (see `get-tile`); null when a short flag leaves the next word's role unknown.
function awsPositionals(args: Words): ReadonlyArray<string> | null {
  const positionals: Array<string> = [];
  let takesValue = false;
  for (const arg of args) {
    if (arg.startsWith("--")) {
      if (
        !AWS_FLAGS_WITHOUT_VALUE.has(optionName(arg)) &&
        abbreviatesLongOption(arg, [...AWS_FLAGS_WITHOUT_VALUE])
      )
        return null;
      takesValue = !arg.includes("=") && !AWS_FLAGS_WITHOUT_VALUE.has(arg);
    } else if (takesValue) {
      takesValue = false;
    } else if (arg.startsWith("-")) {
      return null;
    } else {
      positionals.push(arg);
    }
  }
  return positionals;
}

const isRefusedAwsOption = (arg: string): boolean =>
  !AWS_GLOBAL_OPTIONS.has(optionName(arg)) && abbreviatesLongOption(arg, [...AWS_REFUSED_OPTIONS]);

function isReadOnlyAws(args: Words): boolean {
  if (args.some(isRefusedAwsOption)) return false;
  const positionals = awsPositionals(args);
  if (positionals?.length !== 2) return false;
  const operation = positionals[1] ?? "";
  return (
    AWS_READ_OPERATION.test(operation) &&
    !AWS_REFUSED_OPERATIONS.has(operation) &&
    !operation.split("-").some((segment) => AWS_REFUSED_SEGMENTS.has(segment))
  );
}

const always = (): boolean => true;

// `jq -n env` and `jq -n '$ENV'` print the process environment.
const JQ_READS_ENVIRONMENT = /\$ENV\b|\benv\b/;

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
  ["jq", (args) => !args.some((arg) => JQ_READS_ENVIRONMENT.test(arg))],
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
