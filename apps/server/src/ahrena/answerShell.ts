// oxlint-disable effecttsgo/node-builtin-import -- A synchronous judgement inside a tool-call hook.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  alias,
  assignments,
  awk,
  deno,
  editor,
  evaluate,
  fd,
  find,
  judgeAssignment,
  lua,
  make,
  node,
  osascript,
  perl,
  php,
  python,
  rscript,
  ruby,
  sed,
  shell,
  source,
  swift,
  tar,
  tclsh,
  trap,
} from "./answerShellCode.ts";
import { git } from "./answerShellGit.ts";
import {
  namesWritten,
  PLAIN,
  PREFIXES,
  READERS,
  RUNNERS,
  writesProtected,
} from "./answerShellProtected.ts";
import {
  aws,
  cloud,
  curl,
  docker,
  gh,
  glab,
  gsutil,
  httpie,
  MESSAGE_SENDERS,
  messageSender,
  messenger,
  rsync,
  scp,
  shortcuts,
  wget,
} from "./answerShellRemote.ts";
import {
  always,
  ask,
  firstOperand,
  hasLongFlag,
  hasShortFlag,
  hasUnresolvedOption,
  isOption,
  programOf,
  subcommand,
  texts,
  worst,
  type AnswerShellOptions,
  type Context,
  type Rule,
  type ShellVerdict,
  type Words,
} from "./answerShellWords.ts";
import { expandHome, type ProtectedPathOptions } from "./protectedPaths.ts";
import {
  abbreviatesLongOption,
  parseShellCommands,
  type ShellCommand,
  type ShellWord,
} from "./readOnlyShell.ts";
import { contains, resolveReal } from "./readRoots.ts";

export type { AnswerShellOptions, ShellVerdict };

// A refusal list: recoverable work is "allowed"; "needs-ask" destroys, is hard to reverse or reaches
// another machine or account. "message" speaks in the user's name, and like "agent" and
// "environment" no ask lifts it. A word the parser cannot resolve, where it could turn a listed
// command into one of those, needs the ask. Scripts and build targets are not opened.

// Code a command carries, judged as a line of its own.
function judgeLine(line: string, context: Context): ShellVerdict {
  if (context.depth > 8) return "needs-ask";
  const commands = parseShellCommands(line);
  if (commands === null) return "needs-ask";
  const words = commands.flatMap((command) => command.words);
  let { movedTo } = context;
  for (const {
    words: [program, target],
  } of commands)
    if (/^(cd|pushd)$/.test(program?.text ?? "") && target !== undefined) {
      const { cwd, home } = context.options;
      movedTo = NodePath.resolve(movedTo ?? cwd ?? "/", expandHome(target.text, home));
    }
  const inner: Context = {
    ...context,
    movedTo,
    moved: context.moved || commands.some((c) => /^(cd|pushd)$/.test(c.words[0]?.text ?? "")),
    // `for TMPDIR in` and `read TMPDIR` set it too.
    ownTmpdir: context.ownTmpdir || words.some(({ text }) => /^TMPDIR($|=)/.test(text)),
    links: context.links || words.some((word) => programOf(word) === "ln"),
    depth: context.depth + 1,
  };
  return worst(commands.map((command) => judgeCommand(command, inner)));
}

// Recursive delete: free only where every target is inside a temporary or scratch directory.

const realOf = (path: string): string | null => resolveReal(NodePath.resolve(path));

function freeRoots({ options }: Context): ReadonlyArray<string> {
  const roots = [...(options.tmpDirs ?? [NodeOS.tmpdir(), "/tmp"])];
  const { cwd, scratchRoot } = options;
  if (cwd && scratchRoot && realOf(NodePath.dirname(cwd)) === realOf(scratchRoot)) roots.push(cwd);
  return roots.flatMap((root) => realOf(root) ?? []);
}

function isDisposable(word: ShellWord, context: Context): boolean {
  // A link the same line makes can lead any path out.
  if (word.substituted || context.links) return false;
  const tmpdir = context.ownTmpdir ? null : (context.options.tmpDirs?.[0] ?? NodeOS.tmpdir());
  const text =
    tmpdir === null ? word.text : word.text.replace(/^\$(TMPDIR\b|\{TMPDIR\})/, () => tmpdir);
  if (text.includes("$") || text.includes("{") || text.startsWith("~")) return false;
  const segments = text.split("/");
  const glob = segments.findIndex((segment) => /[*?[]/.test(segment));
  // A pattern above the last segment can match a link that leads elsewhere.
  if (glob !== -1 && glob !== segments.length - 1) return false;
  const fixed = glob === -1 ? text : segments.slice(0, glob).join("/") || ".";
  // A shell keeps its directory between calls, so a relative target names nothing known.
  if (!NodePath.isAbsolute(fixed)) return false;
  // Not normalised before the links are followed: `link/..` is the parent of where the link leads.
  const real = resolveReal(fixed);
  if (real === null) return false;
  return freeRoots(context).some((root) => contains(root, real) && (glob !== -1 || real !== root));
}

const rm: Rule = (args, context) => {
  const end = args.findIndex((arg) => arg.text === "--");
  const options = (end === -1 ? args : args.slice(0, end)).filter((arg) => isOption(arg.text));
  // A word that is wholly computed may be the flag that makes the delete recursive.
  const computed =
    hasUnresolvedOption(args) || args.some((arg) => arg.dynamic && arg.text.startsWith("$"));
  const recursive = hasShortFlag(options, /[rR]/) || hasLongFlag(options, ["--recursive"]);
  const targets = args.filter((arg, index) =>
    end === -1 || index < end ? !isOption(arg.text) : index > end,
  );
  if (!recursive && !computed) return "allowed";
  return ask(targets.length === 0 || !targets.every((target) => isDisposable(target, context)));
};

const needsAsk = always("needs-ask");

// Allowed when the subcommand is one of the reads.
const reading =
  (reads: string, valued: ReadonlyArray<string> = []): Rule =>
  (args) =>
    ask(!reads.split(" ").includes(subcommand(args, new Set(valued))) && args.length > 0);

const PACKAGE_VALUED = new Set(["--filter", "-F", "-C", "--dir", "--prefix", "--cwd", "-w"]);

// Emptying a package cache or store.
const clearsCache = (args: Words): boolean =>
  texts(args).some(
    (word, index) =>
      /^(clean|clear|purge|remove|rm|delete|prune)$/.test(word) &&
      /^(cache|store)$/.test(args[index - 1]?.text ?? ""),
  );

// In pnpm, `-w` is `--workspace-root` and takes no value.
const PNPM_VALUED = new Set([...PACKAGE_VALUED].filter((option) => option !== "-w"));
const valuedBy = (program: string) => (program === "pnpm" ? PNPM_VALUED : PACKAGE_VALUED);

// `vp test`, `pnpm --filter x run test`: what follows are the test runner's filters and paths.
function runsTests(args: Words, valued: ReadonlySet<string> = PACKAGE_VALUED): boolean {
  const at = firstOperand(args, valued);
  const [first = "", second = ""] = texts(args.slice(at, at + 2));
  return /^(t|test(:.*)?)$/.test(first) || (first === "run" && /^test(:|$)/.test(second));
}

// Only the subcommand publishes, so only a computed one asks.
const packageManager: Rule = (args) =>
  ask(
    !runsTests(args) &&
      (clearsCache(args) ||
        texts(args).some((word) => /^(publish|unpublish|deprecate|dist-tag|owner)$/.test(word)) ||
        args[firstOperand(args, PACKAGE_VALUED)]?.splits === true),
  );

// `--pre` runs its program on every file searched, and `--hostname-bin` runs its own.
const rg: Rule = (args) =>
  ask(
    hasUnresolvedOption(args) ||
      args.some((arg, index) => {
        const option = /^--(?:pre|hostname-bin)(?:=(.*))?$/s.exec(arg.text);
        return option !== null && !READERS.has(option[1] ?? args[index + 1]?.text ?? "");
      }),
  );

const cargo: Rule = (args, context, command) =>
  worst([
    ask(/^(clean|cache)$/.test(subcommand(args.filter((arg) => !arg.text.startsWith("+"))))),
    packageManager(args, context, command),
  ]);

const sysctl: Rule = (args) =>
  ask(
    hasUnresolvedOption(args) ||
      hasShortFlag(args, /[wpf]/) ||
      hasLongFlag(args, ["--write", "--load", "--system"]) ||
      args.some((arg) => arg.text.includes("=")),
  );

const bun: Rule = (args, context, command) =>
  worst([
    packageManager(args, context, command),
    args.some((arg) => /^(-e|--eval|-p|--print|-)$/.test(arg.text))
      ? node(args, context, command)
      : "allowed",
  ]);

// Only signal 0 and the list of signals send nothing; after another signal, `-0` is a process group.
const kill: Rule = (args) => {
  const [first = "", second = ""] = texts(args);
  return ask(!(/^-(0|l|L)$/.test(first) || (first === "-s" && second === "0")));
};

// `--help` or `--version` after command names alone; after an operand it may be a message's text.
const onlyDescribes = (args: Words): boolean =>
  args.length <= 3 &&
  /^(--help|--version|-h|-v|-V)$/.test(args.at(-1)?.text ?? "") &&
  args.slice(0, -1).every((arg) => /^[a-z][a-z-]*$/.test(arg.text));

const agentCli: Rule = (args) => (onlyDescribes(args) ? "allowed" : "agent");

const AHRENA_READS =
  /^(status|(thread|workflow) (list|show)|environment list|policy (show|check))( |$)/;

// The app's own command line: only the named reads run unasked.
const ahrena: Rule = (args) => {
  const words = texts(args);
  if (AHRENA_READS.test(words.join(" ")) || onlyDescribes(args)) return "allowed";
  // Options may sit between the names, and take values.
  const follows = (group: string, verbs: RegExp) =>
    words.includes(group) && words.slice(words.indexOf(group) + 1).some((word) => verbs.test(word));
  if (follows("thread", /^(send|start)$/)) return "agent";
  if (follows("environment", /^(link|unlink)$/)) return "environment";
  return "needs-ask";
};

// Command lines often named without being run: a workspace, a package, an image, a folder.
const APP_COMMANDS: Readonly<Record<string, Rule>> = {
  ahrena,
  "ahrena-code": ahrena,
  claude: agentCli,
  "claude-code": agentCli,
  codex: agentCli,
};

const DESTRUCTIVE = (
  "sudo doas su pkill killall shred mkfs shutdown reboot halt poweroff rimraf del-cli " +
  "ssh sftp telnet nc ncat netcat socat ftp lftp gh-pages hub " +
  "vercel netlify fly flyctl heroku wrangler supabase firebase serverless sls cdk sam pulumi " +
  "ansible ansible-playbook psql mysql mariadb mongosh mongo redis-cli stripe PowerShell pwsh " +
  "sqlite3 wipefs fdisk parted at batch"
)
  .toLowerCase()
  .split(" ");

const RULES: Readonly<Record<string, Rule>> = {
  ...APP_COMMANDS,
  ...Object.fromEntries(MESSAGE_SENDERS.map((name) => [name, messageSender])),
  ...Object.fromEntries(DESTRUCTIVE.map((name) => [name, needsAsk])),
  rm,
  rg,
  git,
  gh,
  glab,
  curl,
  http: httpie,
  https: httpie,
  xh: httpie,
  wget,
  aws,
  gsutil,
  gcloud: cloud,
  az: cloud,
  kubectl: reading("get describe logs top explain version api-resources cluster-info diff", [
    "-n",
    "--namespace",
    "--context",
    "--kubeconfig",
  ]),
  helm: reading("list get status template lint history show search version repo", ["-n"]),
  terraform: reading("fmt validate plan init show output version providers graph get"),
  tofu: reading("fmt validate plan init show output version providers graph get"),
  railway: reading("status logs list whoami help version"),
  docker,
  podman: docker,
  npm: packageManager,
  pnpm: packageManager,
  yarn: packageManager,
  bun,
  vp: packageManager,
  cargo,
  pip: (args) => ask(clearsCache(args)),
  journalctl: (args) =>
    ask(hasLongFlag(args, ["--vacuum-size", "--vacuum-time", "--vacuum-files", "--rotate"])),
  sysctl,
  defaults: reading("read read-type find domains help", ["-host"]),
  simctl: (args) => ask(texts(args).some((word) => /^(delete|erase)$/.test(word))),
  uv: packageManager,
  poetry: packageManager,
  mvn: (args) => ask(args.some((arg) => /(^|:)deploy$/.test(arg.text))),
  gem: (args) => ask(subcommand(args) === "push" || subcommand(args) === "yank"),
  twine: (args) => ask(subcommand(args) === "upload"),
  gog: messenger,
  himalaya: messenger,
  slack: messenger,
  shortcuts,
  scp,
  rsync,
  kill,
  launchctl: reading("list print blame"),
  systemctl: reading("status list-units list-unit-files show cat is-active is-enabled", ["--user"]),
  // With no argument it installs what standard input holds.
  crontab: (args) => ask(args.length === 0 || !args.every((arg) => arg.text === "-l")),
  // `diskutil apfs` groups its own verbs.
  diskutil: (args) => {
    const [verb = "list", nested = ""] = texts(args);
    return ask(!(/^(list|info)$/.test(verb) || (verb === "apfs" && /^list/i.test(nested))));
  },
  tmutil: reading(
    "listbackups listlocalsnapshots listlocalsnapshotdates latestbackup destinationinfo status " +
      "machinedirectory isexcluded compare uniquesize calculatedrift version help",
  ),
  brew: (args) =>
    ask(
      args[firstOperand(args)]?.dynamic === true ||
        (/^(cleanup|autoremove|uninstall|remove|rm|zap)$/.test(subcommand(args)) &&
          !args.some((arg) => arg.text === "-n" || arg.text === "--dry-run")),
    ),
  chmod: (args) => ask(hasShortFlag(args, /R/) || hasLongFlag(args, ["--recursive"])),
  chown: (args) => ask(hasShortFlag(args, /R/) || hasLongFlag(args, ["--recursive"])),
  dd: (args) => ask(args.some((arg) => arg.text.startsWith("of="))),
  truncate: needsAsk,
  find,
  fd,
  fdfind: fd,
  sh: shell,
  bash: shell,
  zsh: shell,
  dash: shell,
  ksh: shell,
  fish: shell,
  eval: evaluate,
  trap,
  source,
  ".": source,
  alias,
  export: assignments,
  declare: assignments,
  typeset: assignments,
  local: assignments,
  readonly: assignments,
  python,
  python3: python,
  node,
  tsx: node,
  "ts-node": node,
  php,
  lua,
  rscript,
  tclsh,
  deno,
  ruby,
  perl,
  swift,
  osascript,
  awk,
  gawk: awk,
  mawk: awk,
  nawk: awk,
  sed,
  gsed: sed,
  vi: editor,
  vim: editor,
  nvim: editor,
  ex: editor,
  make,
  gmake: make,
  tar,
  gtar: tar,
  bsdtar: tar,
};

// `python3.12` runs what `python3` does, and `mkfs.ext4` what `mkfs` does.
const ruleFor = (program: string): Rule | undefined => {
  const name = program
    .replace(/^(python3?|ruby|perl|node|php|lua|pip)[\d.]*$/, "$1")
    .replace(/^mkfs\..*/, "mkfs");
  return Object.hasOwn(RULES, name) ? RULES[name] : undefined;
};

// A program with no rule that is not plain may run the command its arguments name, as may these.
const PACKAGE_RUNNERS = "npm pnpm yarn bun vp uv poetry".split(" ");
const ALSO_LAUNCHES = new Set([...PACKAGE_RUNNERS, "docker", "podman"]);
// An image named `test` is no test subcommand, so a container host is not one of these.
const startsTests = (program: string, args: Words): boolean =>
  PACKAGE_RUNNERS.includes(program) && runsTests(args, valuedBy(program));
const STDIN_ARGUMENTS = new Set(["xargs", "parallel"]);
// Behind these, a runner's name is the program they start, unless an option takes it as its value.
const LAUNCHERS = new Set([
  ...PREFIXES,
  ..."npm pnpm yarn bun vp uv poetry npx bunx uvx pipx".split(" "),
]);
const NAMES_A_VALUE =
  /^(-[IpwFC]|--(package|with|with-requirements|from|workspace|filter|dir|cwd|prefix|python))$/;
const takesNextAsValue = (program: string, option: string): boolean =>
  NAMES_A_VALUE.test(option) && !(program === "pnpm" && option === "-w");

// Package manager verbs whose words name packages.
const NAMES_PACKAGES = new Set(
  "view info show install i add remove rm uninstall un update upgrade up ls list outdated why link unlink".split(
    " ",
  ),
);
const LOOKS_UP_NAMES = new Set(["pgrep", "pidof", "man"]);

// Whether the word at `index` only names one of `APP_COMMANDS` to the program before it.
function onlyNames(program: string, args: Words, index: number): boolean {
  const { text } = args[index]!;
  if (LOOKS_UP_NAMES.has(program)) return true;
  const packages = PACKAGE_RUNNERS.includes(program) || program === "pipx";
  if (packages && NAMES_PACKAGES.has(subcommand(args, valuedBy(program)))) return true;
  // A folder, not a program.
  const folder = text.includes("/") && !/(^|\/)bin\/[^/]+$|^@(anthropic-ai|openai)\//.test(text);
  const before = args[index - 1]?.text ?? "";
  if (!PREFIXES.has(program))
    return folder || takesNextAsValue(program, before) || /^(-t|--tag|--name)$/.test(before);
  // A prefix such as `timeout 60` runs its argument, so only a program before the word can make
  // it a name. No option of the prefix takes it as a value.
  const earlier = args
    .slice(0, index)
    .filter((_, at) => !NAMES_A_VALUE.test(args[at - 1]?.text ?? ""))
    .map(programOf);
  const reads = (name: string) =>
    READERS.has(name) || LOOKS_UP_NAMES.has(name) || /^(find|fd|fdfind)$/.test(name);
  // `git` takes paths too, but some of its subcommands run a bare word.
  return earlier.some(reads) || (folder && earlier.includes("git"));
}

function launched(program: string, args: Words, input: boolean, context: Context): ShellVerdict {
  const fed: Words = STDIN_ARGUMENTS.has(program)
    ? [{ text: "$stdin", dynamic: true, substituted: true, splits: true }]
    : [];
  const verdicts: Array<ShellVerdict> = ["allowed"];
  for (const [index, arg] of args.entries()) {
    // An argument of several words may be a whole command line, also behind `--option=`.
    if (/\s/.test(arg.text))
      verdicts.push(judgeLine(arg.text.replace(/^(-S|--[\w-]+=)/, ""), context));
    if (program === "env") verdicts.push(judgeAssignment(arg.text, context) ?? "allowed");
    const name = programOf(arg);
    const filtersFollow = RUNNERS.has(name) || startsTests(name, args.slice(index + 1));
    const value = takesNextAsValue(program, args[index - 1]?.text ?? "");
    if (filtersFollow && LAUNCHERS.has(program) && !value) break;
    const rule = ruleFor(name);
    if (rule === undefined) continue;
    if (Object.hasOwn(APP_COMMANDS, name) && onlyNames(program, args, index)) continue;
    if (fed.length > 0 && name === "rm") return "needs-ask";
    const command = { words: args, fed: input, redirects: [], writes: [] };
    verdicts.push(rule([...args.slice(index + 1), ...fed], context, command));
  }
  return worst(verdicts);
}

// Words that come before the program of a command.
const RESERVED = new Set(
  "if then elif else do while until ! { } fi done esac coproc noglob nocorrect -".split(" "),
);

function judgeCommand(command: ShellCommand, context: Context): ShellVerdict {
  const verdicts: Array<ShellVerdict> = [
    ask(command.redirects.some((target) => /^\/dev\/(tcp|udp)\//.test(target))),
    writesProtected(command.writes, context),
  ];
  let start = 0;
  for (; start < command.words.length; start += 1) {
    const { text } = command.words[start]!;
    // `function name` and `repeat n`: the command starts after the next word.
    if (text === "function" || text === "repeat") {
      start += 1;
      continue;
    }
    const assigned = judgeAssignment(text, context);
    if (assigned !== null) verdicts.push(assigned);
    else if (!RESERVED.has(text)) break;
  }
  const head: ShellWord | undefined = command.words[start];
  if (head === undefined) return worst(verdicts);
  const args = command.words.slice(start + 1);
  const program = programOf(head);
  // A name the shell computes can be any program.
  if (head.substituted || (head.dynamic && /[$*?{]|\[./.test(program)))
    return worst([...verdicts, "needs-ask"]);
  const rule = ruleFor(program);
  if (rule !== undefined) verdicts.push(rule(args, context, command));
  // `command -v` only looks a name up.
  const looksUp =
    program === "command" &&
    args.slice(0, firstOperand(args)).some((arg) => /^-p*[vV][pvV]*$/.test(arg.text));
  const launches = ALSO_LAUNCHES.has(program)
    ? !startsTests(program, args)
    : !looksUp && rule === undefined && !PLAIN.has(program);
  verdicts.push(namesWritten(program, args, launches, context));
  if (launches) verdicts.push(launched(program, args, command.fed, context));
  return worst(verdicts);
}

const lineContext = (line: string, options: AnswerShellOptions): Context => ({
  options,
  line,
  moved: false,
  ownTmpdir: false,
  links: false,
  depth: 0,
  judgeLine,
  judgeWords: (words, context) =>
    judgeCommand({ words, fed: false, redirects: [], writes: [] }, context),
});

export function judgeAnswerShell(command: unknown, options: AnswerShellOptions = {}): ShellVerdict {
  if (typeof command !== "string") return "needs-ask";
  return judgeLine(command, lineContext(command, options));
}

/**
 * The words of `command` that name a file `names` matches and the command may write, judged as the
 * protected-file ask judges them: a read names none. A line the parser cannot read names none.
 */
export function shellWritesNaming(
  command: string,
  names: (word: string, options: ProtectedPathOptions) => boolean,
  options: AnswerShellOptions = {},
): ReadonlyArray<string> {
  const found: Array<string> = [];
  judgeLine(command, { ...lineContext(command, options), writesNaming: { names, found } });
  return [...new Set(found)];
}

// Programs that print names, sizes and dates and read no file's contents.
const METADATA_PROGRAMS = new Set(["ls", "du", "df", "stat", "find"]);

// Programs that only filter what a pipe feeds them; a file operand is judged like any other.
const PIPE_FILTERS = new Set(["sort", "head", "tail", "wc", "uniq", "cut", "tr", "grep", "column"]);

// `find` actions that run a program, delete or write a file, and options of either program that
// read a list of names or patterns from a file.
const FIND_ACTIONS = /^-(?:exec|execdir|ok|okdir|delete|fls|fprint.*|files0-from)$/;
const DU_FILE_OPTIONS = ["--files0-from", "--exclude-from"];
// A word that starts as a path cannot expand into an option, unless the shell splits it.
const STARTS_AS_PATH = /^(?:\/|~\/|\.{1,2}\/)/;

// Builtins that change what a later program name runs, or run text this check does not read.
const REDEFINES = new Set("alias hash enable builtin command source . eval function".split(" "));

// A word the rebuilt command spells as the shell read it.
const PLAIN_WORD = /^[\w./~:=@%+,*?[\]{}$^!#-]+$/;

// Whatever expands a command into another one is not split here, nor a backslash, which a Windows
// path spells as a separator and the shell reads as an escape.
const UNSPLIT = /`|\$\(|[<>]\(|\\/;

const readsOnlyMetadata = ({ words, redirects, writes }: ShellCommand): boolean => {
  const [program, ...args] = words;
  if (program === undefined || program.dynamic || !METADATA_PROGRAMS.has(program.text))
    return false;
  if (redirects.some((target) => target !== "/dev/null" || !writes.includes(target))) return false;
  // A word the shell computes may become a `find` action or a `du` option.
  if (program.text === "find")
    return !args.some(({ text, dynamic }) => dynamic || FIND_ACTIONS.test(text));
  return program.text !== "du" || !args.some(readsListFromFile);
};

const readsListFromFile = ({ text, dynamic, splits }: ShellWord): boolean =>
  abbreviatesLongOption(text, DU_FILE_OPTIONS) ||
  /^-[A-Za-z]*X/.test(text) ||
  (dynamic && (splits === true || !STARTS_AS_PATH.test(text)));

// True when the command may change what a program name runs on the rest of the line.
const redefinesPrograms = ({ words }: ShellCommand): boolean => {
  if (words.some(({ text }) => /^PATH\+?=/.test(text))) return true;
  const head = words.find(
    ({ text }) => text !== "time" && !RESERVED.has(text) && !/^\w+\+?=/.test(text),
  );
  return REDEFINES.has(head?.text ?? "");
};

const rebuilt = ({ words, redirects }: ShellCommand): string | null => {
  const texts = [...words.map(({ text }) => text), ...redirects];
  return texts.every((text) => PLAIN_WORD.test(text)) ? texts.join(" ") : null;
};

/**
 * The commands of a line that may read file contents, one per line: none for a metadata-only line.
 * Null when the line cannot be split safely, so the caller judges it whole.
 */
export function contentReadingCommands(line: string): ReadonlyArray<string> | null {
  const source = line.replace(/\\\n/g, " ");
  // `name()` defines a function.
  if (UNSPLIT.test(source) || /\(\s*\)/.test(source)) return null;
  const commands = parseShellCommands(source);
  if (commands === null || commands.some(redefinesPrograms)) return null;
  const others: Array<string> = [];
  for (const command of commands) {
    if (readsOnlyMetadata(command)) continue;
    if (command.fed && !PIPE_FILTERS.has(command.words[0]?.text ?? "")) return null;
    const spelled = rebuilt(command);
    if (spelled === null) return null;
    others.push(spelled);
  }
  return others;
}
