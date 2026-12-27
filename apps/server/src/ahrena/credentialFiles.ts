// The files that hold a credential, and the calls and words that name or read one. Narrower than
// `namesSecret` of `readRoots.ts`, which refuses any name with "token" or "secret" in it: a direct
// answer works on source code, where those are ordinary file names.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- A synchronous path judgement inside a tool-call hook.
import * as NodePath from "node:path";

import { expandHome } from "./protectedPaths.ts";
import { parseShellCommands, type ShellCommand } from "./readOnlyShell.ts";
import { resolveReal } from "./readRoots.ts";

const CREDENTIAL_FILES: ReadonlyArray<RegExp> = [
  /(^|\/)\.env(rc|\.(?!(example|sample|template)$)[^/]*)?$/,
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

// The word itself, or the file after `@`, `=` or `:` (`-d @.env`, `--file=.env`, `HEAD:.env`).
const isCredentialWord = (word: string): boolean =>
  [word, word.replace(/^[^=@]*[=@]@?/, ""), word.slice(word.lastIndexOf(":") + 1)].some(
    isCredentialFile,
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

// The words that may name a file the command reads: all of them, whatever the program, but those
// known to be something else.
function readWords(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const at = args.findIndex((arg) => !BEFORE_PROGRAM.test(arg));
  const program = programName(args[at]);
  if (SHOWS_NO_CONTENT.has(program)) return [];
  const rest = args.slice(at + 1);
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

const readFiles = ({ words, redirects, writes }: ShellCommand): ReadonlyArray<string> => [
  ...readWords(words.map(({ text }) => text)),
  ...redirects.filter((target) => !writes.includes(target)),
];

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
  named: (command: ShellCommand) => ReadonlyArray<string>,
): boolean {
  if (typeof command !== "string") return false;
  const commands = commandsOf(command, carries);
  const words = commands === null ? command.split(/[\s;&|<>()"']+/) : commands.flatMap(named);
  return words.some(isCredentialWord);
}

/** True when a word of the line names a credential file, whatever the program does with it. */
export const namesCredentialFile = (command: unknown): boolean =>
  lineNames(command, mayRun, ({ words, redirects }) => [
    ...words.map(({ text }) => text),
    ...redirects,
  ]);

/** True when the line reads a credential file, with whatever program. */
export const readsCredentialFile = (command: unknown): boolean =>
  lineNames(command, runsHere, readFiles);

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
  options: { readonly cwd?: string | null | undefined; readonly home?: string | undefined } = {},
): boolean {
  const fields: Record<string, unknown> =
    typeof toolInput === "object" && toolInput !== null ? { ...toolInput } : {};
  const named = Object.hasOwn(READER_FIELDS, toolName) ? READER_FIELDS[toolName]! : [];
  return named.some((field) => {
    const value = fields[field];
    if (typeof value !== "string") return false;
    const path = NodePath.resolve(options.cwd ?? "/", expandHome(value, options.home));
    return [value, path, resolveReal(path) ?? path].some(isCredentialFile);
  });
}
