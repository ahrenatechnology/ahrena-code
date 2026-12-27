// The protected-file rule of `answerShell.ts`: a command not known to be a read asks when any of its
// words names such a file, whatever the program would do with it.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- A synchronous judgement inside a tool-call hook.
import * as NodePath from "node:path";

import { onlyPrints } from "./answerShellCode.ts";
import { gitWritten } from "./answerShellGit.ts";
import {
  ask,
  isOption,
  programOf,
  subcommand,
  texts,
  type Context,
  type ShellVerdict,
  type Words,
} from "./answerShellWords.ts";
import { namesProtectedPath } from "./protectedPaths.ts";
import { FILE_COMMANDS } from "./readOnlyFileCommands.ts";

// The readers of the read-only check and those of the same kind.
export const READERS: ReadonlySet<string> = new Set([
  ...FILE_COMMANDS.keys(),
  ..."grep egrep fgrep rg diff cmp stat file du jq realpath readlink basename dirname md5 md5sum shasum sha256sum".split(
    " ",
  ),
]);

// The readers, the process lookups, whose words are patterns, and shell words that open no file for
// writing. A shell's `-c` text is judged as a line of its own.
const READS = new Set([
  ...READERS,
  "pgrep",
  "pidof",
  ..."echo printf pwd cd pushd test [ [[ for case select source . export declare typeset local readonly".split(
    " ",
  ),
  ..."sh bash zsh dash ksh fish eval".split(" "),
]);

// Test runners, linters and formatters: their arguments are filters and paths.
export const RUNNERS: ReadonlySet<string> = new Set(
  "pytest unittest vitest jest mocha playwright rspec eslint prettier tsc oxlint oxfmt biome stylelint ruff mypy pyright black isort flake8 pylint".split(
    " ",
  ),
);

// Programs whose words start no other program: the reads, the runners, and those that only take
// paths or names.
export const PLAIN: ReadonlySet<string> = new Set([
  ...READS,
  ...RUNNERS,
  ..."mkdir rmdir touch cp mv ln which type whereis".split(" "),
]);

// Prefixes that change nothing themselves, so a read behind one is still a read.
export const PREFIXES: ReadonlySet<string> = new Set(
  "env command nohup nice time timeout gtimeout stdbuf xargs".split(" "),
);

const FIND_PRINTS_TO_FILE = /^-(fprint0?|fprintf|fls)$/;

// The searches, which read unless a flag writes a file or runs a program that is not a read.
const SEARCHES: Readonly<Record<string, { readonly runs: RegExp; readonly writes?: RegExp }>> = {
  find: { runs: /^-(exec|execdir|ok|okdir)$/, writes: FIND_PRINTS_TO_FILE },
  fd: { runs: /^(-[xX]|--exec(-batch)?)$/ },
  fdfind: { runs: /^(-[xX]|--exec(-batch)?)$/ },
};

// The `defaults` verbs that change no preference.
export const DEFAULTS_READS = "read read-type find domains help";

function reads(program: string, args: Words): boolean {
  if (program === "defaults")
    return DEFAULTS_READS.split(" ").includes(subcommand(args, new Set(["-host"])));
  if ((program === "sed" || program === "gsed") && onlyPrints(args)) return true;
  const search = Object.hasOwn(SEARCHES, program) ? SEARCHES[program] : undefined;
  if (search === undefined) return READS.has(program);
  return !args.some(
    (arg, index) =>
      search.writes?.test(arg.text) === true ||
      (search.runs.test(arg.text) && !READS.has(programOf(args[index + 1]))),
  );
}

// The word, the value after `=` (`--output=P`, `of=P`) and the value joined to a short option (`-oP`).
function namedBy(word: string): ReadonlyArray<string> {
  const equals = word.indexOf("=");
  const value = equals === -1 ? [] : [word.slice(equals + 1)];
  if (!/^-[A-Za-z]/.test(word)) return [word, ...value];
  return [...value, word.slice(2), word.replace(/^-[A-Za-z]+?(?=[~$./])/, "")];
}

// Into a directory, a copy takes the source's name, which no single word spells.
function copiedInto(args: Words): ReadonlyArray<string> {
  const operands = texts(args).filter((word) => !isOption(word));
  const at = texts(args).findIndex((word) => /^(-t|--target-directory)(=|$)/.test(word));
  const target = at === -1 ? undefined : (args[at]!.text.split("=")[1] ?? args[at + 1]?.text);
  const destination = target ?? operands.at(-1) ?? "";
  return operands.map((word) => `${destination}/${NodePath.basename(word)}`);
}

const COPIES = new Set(["cp", "mv", "ln", "install", "rsync"]);

export function writesProtected(words: ReadonlyArray<string>, context: Context): ShellVerdict {
  const { options, moved, movedTo } = context;
  const from = [moved ? null : options.cwd, ...(movedTo === undefined ? [] : [movedTo])];
  return ask(
    words.some((word) => from.some((cwd) => namesProtectedPath(word, { ...options, cwd }))),
  );
}

function written(program: string, args: Words): ReadonlyArray<string> {
  if (reads(program, args)) return [];
  const words = program === "git" ? gitWritten(args) : texts(args);
  const named = words.flatMap(namedBy);
  return COPIES.has(program) ? [...named, ...copiedInto(args)] : named;
}

/** The verdict on the words of one command. `launches` says its arguments may name a program. */
export function namesWritten(
  program: string,
  args: Words,
  launches: boolean,
  context: Context,
): ShellVerdict {
  // A launched copy is judged by what it writes. A launched read, search or `git` is judged as one
  // only behind a prefix; behind any other program every word counts.
  const inner = launches
    ? args.findIndex((arg) => {
        const name = programOf(arg);
        return (
          COPIES.has(name) ||
          (PREFIXES.has(program) &&
            (name === "git" || Object.hasOwn(SEARCHES, name) || READS.has(name)))
        );
      })
    : -1;
  if (inner === -1) return writesProtected(written(program, args), context);
  return writesProtected(
    [
      ...texts(args.slice(0, inner)).flatMap(namedBy),
      ...written(programOf(args[inner]), args.slice(inner + 1)),
    ],
    context,
  );
}
