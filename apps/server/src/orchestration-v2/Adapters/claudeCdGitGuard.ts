/*
 * Claude Code asks a person, even under bypass permissions, before a command that cds and then
 * runs git, which stalls an unattended session. The scan splits on unquoted separators and
 * never reads inside quotes, so a commit message that mentions cd and git does not match. See `#333`.
 */

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

type SimpleCommand = ReadonlyArray<string>;

function isRedirectAmpersand(command: string, index: number): boolean {
  const previous = command[index - 1];
  return previous === ">" || previous === "<" || command[index + 1] === ">";
}

type Heredoc = { readonly delimiter: string; readonly stripTabs: boolean };

function readHeredoc(command: string, start: number): { heredoc: Heredoc; end: number } {
  let index = start + 2;
  const stripTabs = command[index] === "-";
  if (stripTabs) index += 1;
  while (command[index] === " " || command[index] === "\t") index += 1;
  let delimiter = "";
  let quote: string | null = null;
  for (; index < command.length; index += 1) {
    const char = command.charAt(index);
    if (quote !== null) {
      if (char === quote) quote = null;
      else delimiter += char;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === "\\") delimiter += command.charAt(++index);
    else if (/[\s;|&()<>]/.test(char)) break;
    else delimiter += char;
  }
  return { heredoc: { delimiter, stripTabs }, end: index - 1 };
}

/** The index of the newline that ends the heredoc body, or the end of the command. */
function skipHeredocBody(command: string, from: number, heredoc: Heredoc): number {
  let lineStart = from + 1;
  while (lineStart < command.length) {
    const found = command.indexOf("\n", lineStart);
    const lineEnd = found === -1 ? command.length : found;
    const line = command.slice(lineStart, lineEnd);
    if ((heredoc.stripTabs ? line.replace(/^\t+/, "") : line) === heredoc.delimiter) {
      return lineEnd;
    }
    lineStart = lineEnd + 1;
  }
  return command.length;
}

export interface ShellSegment {
  readonly words: SimpleCommand;
  /** The operator that ended it; empty for a newline, a comment or the end of the command. */
  readonly end: "" | ";" | "&" | "|" | "||" | "(" | ")";
  /** An unquoted `>` that moves its standard output. */
  readonly redirectsStdout: boolean;
  /** Inside backticks, wholly or partly. */
  readonly backticked: boolean;
}

type ScanState = {
  readonly segments: Array<ShellSegment>;
  words: Array<string>;
  redirectsStdout: boolean;
  backtickOpen: boolean;
  backticked: boolean;
  word: string | null;
  quote: "'" | '"' | null;
  pending: Array<Heredoc>;
};

function endWord(state: ScanState): void {
  if (state.word !== null) state.words.push(state.word);
  state.word = null;
}

function endCommand(state: ScanState, end: ShellSegment["end"] = ""): void {
  endWord(state);
  const { words, redirectsStdout, backticked } = state;
  state.segments.push({ words, end, redirectsStdout, backticked });
  state.words = [];
  state.redirectsStdout = false;
  state.backticked = state.backtickOpen;
}

/** Reads one character inside quotes and returns the index of the last character it used. */
function scanQuoted(state: ScanState, command: string, index: number): number {
  const char = command.charAt(index);
  if (char === state.quote) {
    state.quote = null;
  } else if (char === "\\" && state.quote === '"') {
    state.word = (state.word ?? "") + command.charAt(index + 1);
    return index + 1;
  } else {
    state.word = (state.word ?? "") + char;
  }
  return index;
}

/** Skips a comment up to its newline, which the main loop reads next. */
function scanComment(state: ScanState, command: string, index: number): number {
  let end = index;
  while (end < command.length && command.charAt(end) !== "\n") end += 1;
  endCommand(state);
  return end - 1;
}

/** The index of the bracket that closes the one at `from`, or null when it never closes. */
function findClosingBracket(
  command: string,
  from: number,
  open: string,
  close: string,
): number | null {
  let depth = 0;
  for (let index = from; index < command.length; index += 1) {
    const char = command.charAt(index);
    if (char === open) depth += 1;
    else if (char === close) depth -= 1;
    if (depth === 0) return index;
  }
  return null;
}

/** Words after which a command still starts, so a `((` there opens arithmetic, not a subshell. */
export const COMMAND_PREFIXES = new Set([
  "do",
  "then",
  "else",
  "elif",
  "if",
  "while",
  "until",
  "!",
  "{",
  "time",
]);

function startsCommand(state: ScanState): boolean {
  return state.word === null && state.words.every((word) => COMMAND_PREFIXES.has(word));
}

/** The last index of a `(( ))` command at `index`: its inner `(` closes right before its outer one. */
function commandArithmeticEnd(command: string, index: number): number | null {
  if (!command.startsWith("((", index)) return null;
  const outer = findClosingBracket(command, index, "(", ")");
  const inner = findClosingBracket(command, index + 1, "(", ")");
  return outer !== null && inner === outer - 1 ? outer : null;
}

/** The last index of an arithmetic expansion or `(( ))` command starting at `index`, or null. */
function arithmeticEnd(state: ScanState, command: string, index: number): number | null {
  const last = command.length - 1;
  if (command.startsWith("$((", index)) {
    return findClosingBracket(command, index + 1, "(", ")") ?? last;
  }
  if (command.startsWith("$[", index)) {
    return findClosingBracket(command, index + 1, "[", "]") ?? last;
  }
  return startsCommand(state) ? commandArithmeticEnd(command, index) : null;
}

/** Keeps an arithmetic expression whole, so a `<<` inside it is not a heredoc. */
function scanArithmetic(state: ScanState, command: string, index: number): number | null {
  const end = arithmeticEnd(state, command, index);
  if (end === null) return null;
  state.word = (state.word ?? "") + command.slice(index, end + 1);
  return end;
}

function scanHeredocStart(state: ScanState, command: string, index: number): number {
  endWord(state);
  const read = readHeredoc(command, index);
  state.pending.push(read.heredoc);
  return read.end;
}

function scanNewline(state: ScanState, command: string, index: number): number {
  endCommand(state);
  let end = index;
  for (const heredoc of state.pending) end = skipHeredocBody(command, end, heredoc);
  state.pending = [];
  return end;
}

/* `2>` and `>&2` leave standard output where it was. */
function movesStdout(state: ScanState, command: string, index: number): boolean {
  if (command[index - 1] === ">") return false;
  const descriptor = /^\d+$/.test(state.word ?? "") ? state.word : "1";
  return descriptor === "1" && !/^&\d/.test(command.slice(index + 1, index + 3));
}

/** Ends a command at `;`, `|`, `||`, `(` or `)` and returns the last index it used. */
function scanOperator(
  state: ScanState,
  command: string,
  index: number,
  operator: ";" | "|" | "(" | ")",
): number {
  if (operator === "|" && command[index + 1] === "|") {
    endCommand(state, "||");
    return index + 1;
  }
  endCommand(state, operator);
  return index;
}

function scanUnquoted(state: ScanState, command: string, index: number): number {
  const char = command.charAt(index);
  if (char === "'" || char === '"') {
    state.quote = char;
    state.word = state.word ?? "";
  } else if (char === "\\") {
    state.word = (state.word ?? "") + command.charAt(index + 1);
    return index + 1;
  } else if (char === ";" || char === "|" || char === "(" || char === ")") {
    return scanOperator(state, command, index, char);
  } else if (char === "&" && !isRedirectAmpersand(command, index)) {
    endCommand(state, "&");
  } else if (char === " " || char === "\t") {
    endWord(state);
  } else {
    if (char === ">") state.redirectsStdout ||= movesStdout(state, command, index);
    if (char === "`") {
      state.backtickOpen = !state.backtickOpen;
      state.backticked = true;
    }
    state.word = (state.word ?? "") + char;
  }
  return index;
}

/** Every stretch between operators, empty ones too, so a reader can follow the structure. */
export function splitShellSegments(command: string): ReadonlyArray<ShellSegment> {
  const state: ScanState = {
    segments: [],
    words: [],
    redirectsStdout: false,
    backtickOpen: false,
    backticked: false,
    word: null,
    quote: null,
    pending: [],
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command.charAt(index);
    const arithmetic = state.quote === null ? scanArithmetic(state, command, index) : null;
    if (arithmetic !== null) index = arithmetic;
    else if (state.quote !== null) index = scanQuoted(state, command, index);
    else if (char === "#" && state.word === null) index = scanComment(state, command, index);
    else if (char === "<" && command.startsWith("<<", index) && command[index + 2] !== "<") {
      index = scanHeredocStart(state, command, index);
    } else if (char === "\n") index = scanNewline(state, command, index);
    else index = scanUnquoted(state, command, index);
  }
  endCommand(state);
  return state.segments;
}

function splitSimpleCommands(command: string): ReadonlyArray<SimpleCommand> {
  return splitShellSegments(command).flatMap(({ words }) => (words.length > 0 ? [words] : []));
}

export function commandWords(simple: SimpleCommand): SimpleCommand {
  let start = 0;
  while (start < simple.length) {
    const word = simple[start] ?? "";
    if (!ENV_ASSIGNMENT.test(word) && word !== "command") break;
    start += 1;
  }
  return simple.slice(start);
}

const HOME = "~";

/** Where a cd goes: its operand, or home for a bare `cd` or `cd --`; null when it is not a cd. */
export function cdTarget(words: SimpleCommand): string | null {
  if (words[0] !== "cd") return null;
  const args = words.slice(1);
  const dash = args.indexOf("--");
  const operands =
    dash === -1 ? args.filter((arg) => arg === "-" || !arg.startsWith("-")) : args.slice(dash + 1);
  return operands[0] ?? HOME;
}

function isGit(words: SimpleCommand): boolean {
  const program = words[0] ?? "";
  return program === "git" || program.endsWith("/git");
}

function isAbsoluteLiteral(target: string): boolean {
  return target.startsWith("/") && !/[$`]/.test(target);
}

/*
 * The directory git runs in: the last cd before it. A cd that is relative to an earlier cd, or
 * cannot be resolved without running the shell, leaves the directory unknown (null).
 */
export function findCdBeforeGit(command: string): { readonly dir: string | null } | null {
  let seen = false;
  let dir: string | null = null;
  for (const simple of splitSimpleCommands(command)) {
    const words = commandWords(simple);
    const target = cdTarget(words);
    if (target !== null) {
      dir = (seen ? isAbsoluteLiteral(target) : target !== "-") ? target : null;
      seen = true;
    } else if (seen && isGit(words)) {
      return { dir };
    }
  }
  return null;
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./~:@%+=,-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

export function cdBeforeGitDenialReason(dir: string | null): string {
  return [
    "Denied: this command changes directory and then runs git. Claude Code asks a person to approve that,",
    "and nobody may be there to answer.",
    `Run git without cd: \`git -C ${dir === null ? "<dir>" : shellQuote(dir)} <subcommand> ...\`, and use absolute paths for other commands`,
    "instead of changing directory. Then rerun it.",
  ].join(" ");
}
