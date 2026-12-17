/*
 * Claude Code asks a person, even under bypass permissions, before a command that cds and then
 * runs git, which stalls an unattended session. The scan splits on unquoted separators and
 * never reads inside quotes, so a commit message that mentions cd and git does not match. See #333.
 */

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

type SimpleCommand = ReadonlyArray<string>;

function isRedirectAmpersand(command: string, index: number): boolean {
  const previous = command[index - 1];
  return previous === ">" || previous === "<" || command[index + 1] === ">";
}

function splitSimpleCommands(command: string): ReadonlyArray<SimpleCommand> {
  const commands: Array<Array<string>> = [];
  let words: Array<string> = [];
  let word: string | null = null;
  let quote: "'" | '"' | null = null;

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
    } else if (char === ";" || char === "|" || char === "\n" || char === "(" || char === ")") {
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
  const operands = dash === -1 ? args.filter((arg) => !arg.startsWith("-")) : args.slice(dash + 1);
  return operands[0] ?? null;
}

function isGit(words: SimpleCommand): boolean {
  const program = words[0] ?? "";
  return program === "git" || program.endsWith("/git");
}

/** The directory of the first `cd` that is followed, in the same command, by a `git`. */
export function findCdBeforeGit(command: string): { readonly dir: string } | null {
  let dir: string | null = null;
  for (const simple of splitSimpleCommands(command)) {
    const words = commandWords(simple);
    if (dir === null) {
      dir = cdTarget(words);
    } else if (isGit(words)) {
      return { dir };
    }
  }
  return null;
}

function shellQuote(value: string): string {
  return /^[A-Za-z0-9_./~:@%+=,-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

export function cdBeforeGitDenialReason(dir: string): string {
  return [
    "Denied: this command changes directory and then runs git. Claude Code asks a person to approve that,",
    "and nobody may be there to answer.",
    `Run git without cd: \`git -C ${shellQuote(dir)} <subcommand> ...\`, and use absolute paths for other commands`,
    "instead of changing directory. Then rerun it.",
  ].join(" ");
}
