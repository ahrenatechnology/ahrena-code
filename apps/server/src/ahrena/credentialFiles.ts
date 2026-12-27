// The files that hold a credential, and the calls and words that name or read one. Narrower than
// `namesSecret` of `readRoots.ts`, which refuses any name with "token" or "secret" in it: a direct
// answer works on source code, where those are ordinary file names.
// oxlint-disable effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expandHome } from "./protectedPaths.ts";
import { parseShellCommands, type ShellCommand } from "./readOnlyShell.ts";
import { contains, resolveReal, workTreeTop } from "./readRoots.ts";

const CREDENTIAL_FILES: ReadonlyArray<RegExp> = [
  /(^|\/)\.env(rc|\.(?!(example|sample|template)$)[^/]*)?$/,
  /(^|\/)\.(ssh|gnupg|aws)\/?$/,
  /(^|\/)\.(ssh|gnupg)\/(?!(config|known_hosts)$)(?![^/]*\.pub$)/,
  /(^|\/)id_(rsa|ed25519|ecdsa|dsa)$/,
  /(^|\/)\.aws\/(credentials|sso\/|cli\/cache\/)/,
  /(^|\/)\.config\/gh\/hosts\.yml$/,
  /(^|\/)\.(netrc|npmrc|pypirc|pgpass|dev\.vars)$/,
  /(^|\/)(credentials|secrets?|tokens?)(\.(json|ya?ml|toml|txt|env|ini))?$/,
  /\.(pem|key|p12|pfx|jks|keystore|tfstate|tfvars)$/,
  /(^|\/)[^/]*kubeconfig$|(^|\/)\.kube\/config$/,
];

export const isCredentialFile = (path: string): boolean =>
  CREDENTIAL_FILES.some((shape) => shape.test(path.toLowerCase()));

// The names a glob is tried against, under the folder the word gives.
const GLOB_CANDIDATES = (
  ".env .env.local .envrc credentials id_rsa id_ed25519 id_ecdsa id_dsa hosts.yml " +
  ".netrc .npmrc .pypirc .pgpass .dev.vars"
).split(" ");

function globShape(glob: string): RegExp | null {
  const body = glob.replace(/\[!?[^\]]*\]|\*|\?|[.+^${}()|[\]\\]/g, (token) => {
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    return token.length > 1 ? token.replace(/^\[!/, "[^") : `\\${token}`;
  });
  // As in a shell, a leading wildcard does not match the dot of a hidden file.
  try {
    return new RegExp(`^${/^[*?]/.test(glob) ? "(?!\\.)" : ""}${body}$`, "i");
  } catch {
    return null;
  }
}

const braces = (word: string): ReadonlyArray<string> => {
  const found = /\{([^{}]*,[^{}]*)\}/.exec(word);
  if (found === null) return [word];
  const after = word.slice(found.index + found[0].length);
  return found[1]!.split(",").flatMap((one) => braces(word.slice(0, found.index) + one + after));
};

// A path, or a glob that could expand to a credential file. A negated glob excludes.
const namesCredential = (word: string): boolean =>
  !word.startsWith("!") &&
  braces(word).some((path) => {
    if (isCredentialFile(path)) return true;
    const at = path.lastIndexOf("/") + 1;
    const name = path.slice(at);
    if (!/[*?[]/.test(name)) return false;
    // A bare `*` names whatever is there, which matters only in a secret folder.
    if (/^[*?]+$/.test(name)) return at > 0 && isCredentialFile(path.slice(0, at));
    const shape = globShape(name);
    return (
      shape !== null &&
      GLOB_CANDIDATES.some(
        (candidate) => shape.test(candidate) && isCredentialFile(path.slice(0, at) + candidate),
      )
    );
  });

// The word itself, or the file after `@`, `=` or `:` (`-d @.env`, `--file=.env`, `HEAD:.env`).
const isCredentialWord = (word: string): boolean =>
  [word, word.replace(/^[^=@]*[=@]@?/, ""), word.slice(word.lastIndexOf(":") + 1)].some(
    namesCredential,
  );

// Programs that show nothing of what a file holds.
const SHOWS_NO_CONTENT = new Set(
  "echo printf ls stat test [ [[ touch mkdir rm chmod which".split(" "),
);
// Their first operand is what to look for, unless an option already gave it: `jq .key` is a filter.
const SEARCHERS = new Set("grep egrep fgrep rg jq".split(" "));
// What may stand before the program a line runs.
const BEFORE_PROGRAM =
  /^(env|command|nohup|nice|time|timeout|gtimeout|stdbuf|xargs|-.*|\d+[smhd]?|\w+=.*)$/;

const programName = (word: string | undefined): string => word?.split("/").at(-1) ?? "";

const programOf = (args: ReadonlyArray<string>) => {
  const at = args.findIndex((arg) => !BEFORE_PROGRAM.test(arg));
  return { program: programName(args[at]), rest: args.slice(at + 1) };
};

// Git subcommands that handle a path and print nothing of the file.
const GIT_PATH_ONLY = new Set(["add", "rm", "check-ignore"]);
const GIT_SHOWS_CONTENT = /^(-[a-zA-Z]*[pie]|--(patch|interactive|edit|pathspec-from-file))/;

const gitHandlesPathsOnly = (rest: ReadonlyArray<string>): boolean => {
  const at = rest.findIndex((arg, index) => !arg.startsWith("-") && rest[index - 1] !== "-C");
  return (
    GIT_PATH_ONLY.has(rest[at] ?? "") &&
    !rest.includes("-c") &&
    !rest.some((arg) => GIT_SHOWS_CONTENT.test(arg))
  );
};

// Option values that are not shown: what `--exclude` leaves out, and the file `--env-file` hands to
// the program, unless `compose config` prints it.
function dropUnread(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const printsEnv = args.some((arg) => arg === "config" || arg === "convert");
  const unread = printsEnv ? /^--exclude(=|$)/ : /^--(exclude|env-file)(=|$)/;
  return args.filter(
    (arg, index) =>
      !unread.test(arg) && !(unread.test(args[index - 1] ?? "") && !args[index - 1]!.includes("=")),
  );
}

// `find` prints names. It reads only when it runs a program, or its output goes to one that does.
function findsNamesOnly(command: ShellCommand, line: ReadonlyArray<ShellCommand>): boolean {
  const { program, rest } = programOf(command.words.map(({ text }) => text));
  return (
    program === "find" &&
    !rest.some((arg) => /^-(exec|ok|files0-from)/.test(arg)) &&
    line.every(
      ({ words, fed }) =>
        words.every(({ substituted }) => !substituted) &&
        (!fed || ["head", "wc", "sort"].includes(programOf(words.map(({ text }) => text)).program)),
    )
  );
}

// The words that may name a file the command reads: all of them, whatever the program, but those
// known to be something else.
function readWords(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const { program, rest: all } = programOf(args);
  if (SHOWS_NO_CONTENT.has(program)) return [];
  if (program === "git" && gitHandlesPathsOnly(all)) return [];
  const rest = dropUnread(all);
  if (SEARCHERS.has(program)) {
    if (rest.some((arg) => /^(-[a-zA-Z]*[ef]|--(regexp|file)(=|$))/.test(arg))) return rest;
    const pattern = rest.findIndex((arg) => !arg.startsWith("-"));
    return rest.filter((_, index) => index !== pattern);
  }
  // The last operand of a copy is written.
  if (program === "cp" && !rest.some((arg) => /^(-t|--target-directory)/.test(arg)))
    return rest.slice(0, -1);
  return rest;
}

const readFiles = (
  command: ShellCommand,
  line: ReadonlyArray<ShellCommand>,
): ReadonlyArray<string> => [
  ...(findsNamesOnly(command, line) ? [] : readWords(command.words.map(({ text }) => text))),
  ...command.redirects.filter((target) => !command.writes.includes(target)),
];

export interface CredentialReadOptions {
  readonly cwd?: string | null | undefined;
  readonly home?: string | undefined;
}

// The checkout's top or a folder that holds the home: where a search of everything meets one.
function holdsCredentials(operand: string, options: CredentialReadOptions): boolean {
  const home = options.home ?? NodeOS.homedir();
  const cwd = options.cwd ?? "/";
  const path = NodePath.resolve(cwd, expandHome(operand, home));
  // With no directory known, a relative operand starts at "/", which holds every home.
  return contains(path, home) || path === (workTreeTop(cwd) ?? cwd);
}

// Options whose value is the next word.
const SEARCH_VALUED = /^(-[a-zA-Z]*[ABCmefgtTdM]|--(regexp|file|glob|type|max-count|context))$/;

interface Search {
  readonly options: ReadonlyArray<readonly [string, string]>;
  readonly operands: ReadonlyArray<string>;
}

function parseSearch(rest: ReadonlyArray<string>): Search {
  const options: Array<readonly [string, string]> = [];
  const positional: Array<string> = [];
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index]!;
    if (!arg.startsWith("-")) positional.push(arg);
    else if (SEARCH_VALUED.test(arg)) options.push([arg, rest[(index += 1)] ?? ""]);
    else {
      const equals = arg.indexOf("=");
      options.push(equals === -1 ? [arg, ""] : [arg.slice(0, equals), arg.slice(equals + 1)]);
    }
  }
  const given = options.some(([name]) => /^(-[a-zA-Z]*[ef]|--(regexp|file))$/.test(name));
  return { options, operands: given ? positional : positional.slice(1) };
}

// True when the globs a search is given keep it off the credential files.
function narrows(globs: ReadonlyArray<string>): boolean {
  const excluded = globs.some((glob) => /^!(\*\*\/)?\.env\*$/.test(glob));
  const included = globs.filter((glob) => !glob.startsWith("!"));
  return excluded || (included.length > 0 && !included.some(namesCredential));
}

function grepSearchesAll({ options }: Search): boolean {
  const names = options.map(([name]) => name);
  if (!names.some((name) => /^(-[a-zA-Z]*[rR][a-zA-Z]*|--(dereference-)?recursive)$/.test(name)))
    return false;
  const globs = options.flatMap(([name, value]) => {
    if (name === "--include") return [value];
    return name === "--exclude" ? [`!${value}`] : [];
  });
  return !narrows(globs);
}

// ripgrep skips hidden and ignored files unless told not to.
function rgSearchesAll({ options }: Search): boolean {
  const all = /^(-[a-zA-Z]*[u.][a-zA-Z]*|--hidden|--unrestricted|--no-ignore.*)$/;
  if (!options.some(([name]) => all.test(name))) return false;
  if (options.some(([name]) => name === "-t" || name === "--type")) return false;
  return !narrows(
    options.flatMap(([name, value]) => (name === "-g" || name === "--glob" ? [value] : [])),
  );
}

// A recursive search that prints what it finds, over a folder that could hold a credential file.
function searchesCredentials(command: ShellCommand, options: CredentialReadOptions): boolean {
  const { program, rest } = programOf(command.words.map(({ text }) => text));
  if (!SEARCHERS.has(program) || program === "jq") return false;
  const search = parseSearch(rest);
  // `-l` lists names only.
  if (search.options.some(([name]) => /^(-[a-zA-Z]*l|--files(-with.*)?)$/.test(name))) return false;
  const all = program === "rg" ? rgSearchesAll(search) : grepSearchesAll(search);
  const operands = search.operands.length > 0 ? search.operands : ["."];
  return all && operands.some((operand) => holdsCredentials(operand, options));
}

type Carries = (words: ShellCommand["words"], index: number) => boolean;

// A shell's `-c` script and what `eval` is given, which run here; and any argument of several words,
// which some program may.
const runsHere: Carries = (words, index) =>
  /^-[a-z]*c$/.test(words[index - 1]?.text ?? "") || (index > 0 && words[0]?.text === "eval");
const mayRun: Carries = (words, index) => /\s/.test(words[index]!.text);

// Every command of the line, those `carries` finds in an argument included.
function commandsOf(line: string, carries: Carries, depth = 0): ReadonlyArray<ShellCommand> | null {
  const commands = parseShellCommands(line);
  if (commands === null || depth > 4) return null;
  const carried = commands.flatMap(({ words }) =>
    words.flatMap(({ text }, index) =>
      carries(words, index) ? (commandsOf(text, carries, depth + 1) ?? []) : [],
    ),
  );
  return [...commands, ...carried];
}

function lineNames(
  command: unknown,
  carries: Carries,
  named: (command: ShellCommand, line: ReadonlyArray<ShellCommand>) => ReadonlyArray<string>,
): boolean {
  if (typeof command !== "string") return false;
  const commands = commandsOf(command, carries);
  const words =
    commands === null
      ? command.split(/[\s;&|<>()"']+/)
      : commands.flatMap((one) => named(one, commands));
  return words.some(isCredentialWord);
}

/** True when a word of the line names a credential file, whatever the program does with it. */
export const namesCredentialFile = (command: unknown): boolean =>
  lineNames(command, mayRun, ({ words, redirects }) => [
    ...words.map(({ text }) => text),
    ...redirects,
  ]);

/** True when the line reads a credential file, with whatever program. */
export const readsCredentialFile = (
  command: unknown,
  options: CredentialReadOptions = {},
): boolean =>
  lineNames(command, runsHere, readFiles) ||
  (typeof command === "string" &&
    (commandsOf(command, runsHere) ?? []).some((one) => searchesCredentials(one, options)));

// Plain English as much as a file name, when it carries no folder and no extension.
const ENGLISH_WORDS = /^(credentials|secrets?|tokens?)$/i;

/** True when prose, such as a prompt, names a credential file. */
export const mentionsCredentialFile = (prose: unknown): boolean =>
  typeof prose === "string" &&
  prose
    .split(/[\s"'`()<>[\]{},;|&]+/)
    .map((word) => word.replace(/[.:!?]+$/, ""))
    .some((word) => !ENGLISH_WORDS.test(word) && isCredentialWord(word));

// The fields of the built-in readers that name what is read.
const READER_FIELDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  Read: ["file_path"],
  Grep: ["path", "glob"],
};

/** True when a built-in read is of a credential file, as written or by its real path. */
export function toolReadsCredentialFile(
  toolName: string,
  toolInput: unknown,
  options: CredentialReadOptions = {},
): boolean {
  const fields: Record<string, unknown> =
    typeof toolInput === "object" && toolInput !== null ? { ...toolInput } : {};
  const named = Object.hasOwn(READER_FIELDS, toolName) ? READER_FIELDS[toolName]! : [];
  // A search from above the home meets its credential files; one of a checkout stays ordinary.
  const { path: from, glob } = fields;
  if (
    toolName === "Grep" &&
    typeof from === "string" &&
    !(typeof glob === "string" && narrows(braces(glob)))
  ) {
    const home = options.home ?? NodeOS.homedir();
    if (contains(NodePath.resolve(options.cwd ?? "/", expandHome(from, home)), home)) return true;
  }
  return named.some((field) => {
    const value = fields[field];
    if (typeof value !== "string" || value.startsWith("!")) return false;
    const path = NodePath.resolve(options.cwd ?? "/", expandHome(value, options.home));
    return [value, path, resolveReal(path) ?? path].some(namesCredential);
  });
}
