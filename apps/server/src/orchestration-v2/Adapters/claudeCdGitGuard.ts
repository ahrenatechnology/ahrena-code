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

function splitSimpleCommands(command: string): ReadonlyArray<SimpleCommand> {
  const commands: Array<Array<string>> = [];
  let words: Array<string> = [];
  let word: string | null = null;
  let quote: "'" | '"' | null = null;
  let pending: Array<Heredoc> = [];

  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command.charAt(index);
    if (quote !== null) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"') word = (word ?? "") + command.charAt(++index);
      else word = (word ?? "") + char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word = word ?? "";
    } else if (char === "\\") {
      word = (word ?? "") + command.charAt(++index);
    } else if (char === "#" && word === null) {
      while (index < command.length && command.charAt(index) !== "\n") index += 1;
      endCommand();
    } else if (char === "<" && command.startsWith("<<", index) && command[index + 2] !== "<") {
      endWord();
      const read = readHeredoc(command, index);
      pending.push(read.heredoc);
      index = read.end;
    } else if (char === "\n") {
      endCommand();
      for (const heredoc of pending) index = skipHeredocBody(command, index, heredoc);
      pending = [];
    } else if (char === ";" || char === "|" || char === "(" || char === ")") {
      endCommand();
    } else if (char === "&" && !isRedirectAmpersand(command, index)) {
      endCommand();
    } else if (char === " " || char === "\t") {
      endWord();
    } else {
      word = (word ?? "") + char;
    }
  }
  endCommand();
  return commands;
}

function commandWords(simple: SimpleCommand): SimpleCommand {
  let start = 0;
  while (start < simple.length) {
    const word = simple[start] ?? "";
    if (!ENV_ASSIGNMENT.test(word) && word !== "command") break;
    start += 1;
  }
  return simple.slice(start);
}

function cdTarget(words: SimpleCommand): string | null {
  if (words[0] !== "cd") return null;
  const args = words.slice(1);
  const dash = args.indexOf("--");
  const operands =
    dash === -1 ? args.filter((arg) => arg === "-" || !arg.startsWith("-")) : args.slice(dash + 1);
  return operands[0] ?? null;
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
