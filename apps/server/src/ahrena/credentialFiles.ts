// The files that hold a credential, and the shell lines that name or read one. Narrower than
// `namesSecret` of `readRoots.ts`, which refuses any name with "token" or "secret" in it: a direct
// answer works on source code, where those are ordinary file names.
import { parseShellCommands, type ShellCommand } from "./readOnlyShell.ts";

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

// The word itself, or the file after `@` or `=` (`-d @.env`, `-F f=@.env`, `--file=.env`).
const isCredentialWord = (word: string): boolean =>
  [word, word.replace(/^[^=@]*[=@]@?/, "")].some(isCredentialFile);

const READERS = new Set("cat head tail sed grep egrep fgrep rg".split(" "));
// Their first operand is what to look for, unless an option already gave it.
const SEARCHERS = new Set("grep egrep fgrep rg".split(" "));

function readFiles({ words, redirects }: ShellCommand): ReadonlyArray<string> {
  const at = words.findIndex(({ text }) => READERS.has(text.split("/").at(-1) ?? ""));
  if (at === -1) return [];
  const args = words.slice(at + 1).map(({ text }) => text);
  const program = words[at]!.text.split("/").at(-1) ?? "";
  const given = args.some((arg) => /^(-[a-zA-Z]*[ef]|--(regexp|file)(=|$))/.test(arg));
  const pattern =
    SEARCHERS.has(program) && !given ? args.findIndex((arg) => !arg.startsWith("-")) : -1;
  return [...args.filter((_, index) => index !== pattern), ...redirects];
}

type Carries = (words: ShellCommand["words"], index: number) => boolean;

// A shell's `-c` script, which runs here; and any argument of several words, which some program may.
const runsHere: Carries = (words, index) => /^-[a-z]*c$/.test(words[index - 1]?.text ?? "");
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

/** True when the line prints a credential file with `cat`, `head`, `tail`, `sed` or a search. */
export const readsCredentialFile = (command: unknown): boolean =>
  lineNames(command, runsHere, readFiles);
