// oxlint-disable effecttsgo/node-builtin-import -- A synchronous judgement inside a tool-call hook.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  abbreviatesLongOption,
  isReadOnlyGhApi,
  parseShellCommands,
  type ShellCommand,
  type ShellWord,
} from "./readOnlyShell.ts";
import { contains, resolveReal } from "./readRoots.ts";

// A refusal list: recoverable work is "allowed"; "needs-ask" destroys, is hard to reverse or reaches
// another machine or account; "message" speaks in the user's name. What the parser cannot see
// through, and could hide one of those, needs the ask. Scripts and build targets are not opened.
export type ShellVerdict = "allowed" | "needs-ask" | "message";

export interface AnswerShellOptions {
  readonly cwd?: string | null | undefined;
  readonly home?: string | undefined;
  // Ahrena's scratch folder; a working directory directly below it is the chat's scratchpad.
  readonly scratchRoot?: string | undefined;
  readonly tmpDirs?: ReadonlyArray<string> | undefined;
}

interface Context {
  readonly options: AnswerShellOptions;
  // The line changes directory, so a relative path names nothing known.
  readonly moved: boolean;
  // The line sets TMPDIR, so `$TMPDIR` is not the temporary directory.
  readonly ownTmpdir: boolean;
  readonly depth: number;
}

type Words = ReadonlyArray<ShellWord>;
type Rule = (args: Words, context: Context, command: ShellCommand) => ShellVerdict;

const worst = (verdicts: ReadonlyArray<ShellVerdict>): ShellVerdict =>
  verdicts.includes("message")
    ? "message"
    : verdicts.includes("needs-ask")
      ? "needs-ask"
      : "allowed";

const ask = (needed: boolean): ShellVerdict => (needed ? "needs-ask" : "allowed");

const texts = (args: Words): ReadonlyArray<string> => args.map((arg) => arg.text);

const isOption = (word: string): boolean => word.startsWith("-") && word.length > 1;

const hasShortFlag = (args: Words, flags: RegExp): boolean =>
  args.some((arg) => /^-[A-Za-z0-9]+$/.test(arg.text) && flags.test(arg.text.slice(1)));

const hasLongFlag = (args: Words, names: ReadonlyArray<string>): boolean =>
  args.some((arg) => abbreviatesLongOption(arg.text, names));

// The first word that is not an option or the value of one of `valued`.
function firstOperand(args: Words, valued: ReadonlySet<string> = new Set()): number {
  let index = 0;
  while (index < args.length && isOption(args[index]!.text))
    index += valued.has(args[index]!.text) ? 2 : 1;
  return index;
}

const subcommand = (args: Words, valued?: ReadonlySet<string>): string =>
  args[firstOperand(args, valued)]?.text ?? "";

// An endpoint that delivers a message in the name of whoever holds the credential.
const MESSAGE_ENDPOINT =
  /slack\.com\/api\/(chat\.(post|schedule|update|me)|files\.)|hooks\.slack\.com|discord(app)?\.com\/api\/(webhooks|channels\/[^/]+\/messages)|api\.telegram\.org\/bot[^/]*\/send|gmail\.googleapis\.com\/[^"' ]*\/send|api\.(sendgrid|mailgun|twilio|postmarkapp|resend)\.|graph\.microsoft\.com\/[^"' ]*(sendMail|messages)/i;

const namesEndpoint = (args: Words): boolean => args.some((arg) => MESSAGE_ENDPOINT.test(arg.text));

// Code a command carries, judged as a line of its own.
function judgeText(line: string, context: Context): ShellVerdict {
  if (context.depth > 8) return "needs-ask";
  const commands = parseShellCommands(line);
  if (commands === null) return "needs-ask";
  const words = commands.flatMap((command) => texts(command.words));
  const inner: Context = {
    ...context,
    moved: context.moved || commands.some((c) => /^(cd|pushd)$/.test(c.words[0]?.text ?? "")),
    ownTmpdir: context.ownTmpdir || words.some((word) => word.startsWith("TMPDIR=")),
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
  if (word.substituted) return false;
  const tmpdir = context.ownTmpdir ? null : (context.options.tmpDirs?.[0] ?? NodeOS.tmpdir());
  const text =
    tmpdir === null ? word.text : word.text.replace(/^\$(TMPDIR\b|\{TMPDIR\})/, () => tmpdir);
  if (text.includes("$") || text.includes("{") || text.startsWith("~")) return false;
  const segments = text.split("/");
  const glob = segments.findIndex((segment) => /[*?[]/.test(segment));
  if (glob !== -1 && segments.slice(glob).includes("..")) return false;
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
  const computed = args.some((arg) => arg.dynamic && arg.text.startsWith("$"));
  const recursive = hasShortFlag(options, /[rR]/) || hasLongFlag(options, ["--recursive"]);
  const targets = args.filter((arg, index) =>
    end === -1 || index < end ? !isOption(arg.text) : index > end,
  );
  if (!recursive && !computed) return "allowed";
  return ask(targets.length === 0 || !targets.every((target) => isDisposable(target, context)));
};

// Git.

const GIT_VALUED = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--config-env"]);

const GIT_PLAIN = new Set(
  (
    "status log show diff add commit fetch pull merge cherry-pick revert init clone blame grep " +
    "ls-files ls-remote rev-parse rev-list describe shortlog cat-file merge-base name-rev " +
    "for-each-ref show-ref symbolic-ref mv apply am count-objects whatchanged archive version help " +
    "format-patch range-diff check-ignore check-attr remote"
  ).split(" "),
);

const PROTECTED_BRANCHES = new Set(["main", "master", "trunk", "develop"]);

// The branch the remote calls its default, when the repository recorded one.
function recordedDefault(directory: string | null | undefined, remote: string): string | null {
  for (let at = directory ?? ""; NodePath.isAbsolute(at); at = NodePath.dirname(at)) {
    try {
      const dot = NodePath.join(at, ".git");
      let git = dot;
      if (NodeFS.statSync(dot).isFile()) {
        git = NodePath.resolve(at, NodeFS.readFileSync(dot, "utf8").replace("gitdir:", "").trim());
        const common = NodePath.join(git, "commondir");
        if (NodeFS.existsSync(common))
          git = NodePath.resolve(git, NodeFS.readFileSync(common, "utf8").trim());
      }
      const head = NodeFS.readFileSync(NodePath.join(git, "refs/remotes", remote, "HEAD"), "utf8");
      return head.trim().split(`refs/remotes/${remote}/`)[1] ?? null;
    } catch {
      if (at === NodePath.dirname(at)) return null;
    }
  }
  return null;
}

const PUSH_HARMLESS = new Set(
  "-u --set-upstream -q --quiet -v --verbose --progress --no-progress --no-verify --verify --porcelain --atomic --no-tags --thin".split(
    " ",
  ),
);

// A push goes through only when the line itself names a remote and, for every ref, a destination
// that is not the default branch.
function gitPush(args: Words, directory: string | null | undefined): ShellVerdict {
  if (args.some((arg) => arg.text === "--dry-run" || arg.text === "-n")) return "allowed";
  if (args.some((arg) => isOption(arg.text) && !PUSH_HARMLESS.has(arg.text))) return "needs-ask";
  const [remote, ...refs] = args.filter((arg) => !isOption(arg.text));
  if (remote === undefined || refs.length === 0 || [remote, ...refs].some((word) => word.dynamic))
    return "needs-ask";
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(remote.text)) return "needs-ask";
  const recorded = recordedDefault(directory, remote.text);
  return ask(
    refs.some((ref) => {
      if (ref.text.startsWith("+") || ref.text.startsWith(":")) return true;
      const target = ref.text.slice(ref.text.indexOf(":") + 1).replace(/^refs\/heads\//, "");
      return (
        target === "" ||
        target === "HEAD" ||
        target === "@" ||
        target.startsWith("refs/") ||
        PROTECTED_BRANCHES.has(target) ||
        target === recorded
      );
    }),
  );
}

// Settings whose value git runs as a command.
const GIT_RUNS =
  /^(alias\..+|core\.(hookspath|sshcommand|fsmonitor|pager|editor)|.+\.(command|program|cmd|textconv|clean|smudge|driver|helper))$/i;

function gitSetting(key: string, value: string | undefined, context: Context): ShellVerdict {
  if (!GIT_RUNS.test(key) || value === undefined) return "allowed";
  if (/^core\.hookspath$/i.test(key)) return "needs-ask";
  const alias = /^alias\./i.test(key) && !value.startsWith("!");
  return judgeText(alias ? `git ${value}` : value.replace(/^!/, ""), context);
}

function gitCheckout(args: Words, directory: string | null | undefined): ShellVerdict {
  if (
    hasShortFlag(args, /[fpB]/) ||
    hasLongFlag(args, ["--force", "--ours", "--theirs", "--patch", "--pathspec-from-file"]) ||
    args.some((arg) => arg.text === "--" || arg.text === "." || arg.dynamic)
  )
    return "needs-ask";
  if (hasShortFlag(args, /b/) || hasLongFlag(args, ["--orphan"])) return "allowed";
  const operands = args.filter((arg) => !isOption(arg.text));
  // A word that is a file here is a path to discard, not a branch to switch to.
  const isFile = (word: string) => NodeFS.existsSync(NodePath.resolve(directory ?? "/", word));
  return ask(operands.length > 1 || operands.some((operand) => isFile(operand.text)));
}

const GIT_RULES: Readonly<
  Record<
    string,
    (args: Words, directory: string | null | undefined, context: Context) => ShellVerdict
  >
> = {
  push: (args, directory) => gitPush(args, directory),
  checkout: (args, directory) => gitCheckout(args, directory),
  switch: (args) =>
    ask(
      hasShortFlag(args, /[fC]/) ||
        hasLongFlag(args, ["--force", "--discard-changes", "--force-create"]),
    ),
  restore: (args) =>
    ask(
      !(hasShortFlag(args, /S/) || hasLongFlag(args, ["--staged"])) ||
        hasShortFlag(args, /W/) ||
        hasLongFlag(args, ["--worktree"]),
    ),
  reset: (args) => ask(hasLongFlag(args, ["--hard", "--merge", "--keep"])),
  clean: (args) => ask(!(hasShortFlag(args, /n/) || hasLongFlag(args, ["--dry-run"]))),
  branch: (args) => ask(hasShortFlag(args, /[DMCf]/) || hasLongFlag(args, ["--force"])),
  tag: (args) => ask(hasShortFlag(args, /[df]/) || hasLongFlag(args, ["--delete", "--force"])),
  stash: (args) => ask(["drop", "clear"].includes(subcommand(args))),
  reflog: (args) => ask(["expire", "delete"].includes(subcommand(args))),
  worktree: (args) =>
    ask(
      subcommand(args) === "remove" && (hasShortFlag(args, /f/) || hasLongFlag(args, ["--force"])),
    ),
  rm: (args) => ask(hasShortFlag(args, /f/) || hasLongFlag(args, ["--force"])),
  rebase: (args, _directory, context) => {
    const at = args.findIndex((arg) => arg.text === "-x" || arg.text === "--exec");
    return at === -1 ? "allowed" : judgeText(args[at + 1]?.text ?? "", context);
  },
  submodule: (args) =>
    ask(
      !["status", "init", "update", "add", "sync", "summary"].includes(subcommand(args)) ||
        hasShortFlag(args, /f/) ||
        hasLongFlag(args, ["--force"]),
    ),
  config: (args, _directory, context) => {
    const at = args.findIndex((arg) => GIT_RUNS.test(arg.text));
    return at === -1 ? "allowed" : gitSetting(args[at]!.text, args[at + 1]?.text, context);
  },
};

const git: Rule = (args, context) => {
  const start = firstOperand(args, GIT_VALUED);
  let directory = context.moved ? null : context.options.cwd;
  const verdicts: Array<ShellVerdict> = [];
  for (let index = 0; index < start; index += 1) {
    const value = args[index + 1]?.text ?? "";
    if (args[index]!.text === "-C") directory = NodePath.resolve(directory ?? "/", value);
    if (args[index]!.text === "-c") {
      const at = value.indexOf("=");
      verdicts.push(
        gitSetting(value.slice(0, at), at === -1 ? undefined : value.slice(at + 1), context),
      );
    }
    if (GIT_VALUED.has(args[index]!.text)) index += 1;
  }
  const name = args[start];
  if (name === undefined) return worst(verdicts);
  const rest = args.slice(start + 1);
  // `--upload-pack` and its kind name a program to run.
  if (hasLongFlag(rest, ["--upload-pack", "--receive-pack"])) return "needs-ask";
  const rule = Object.hasOwn(GIT_RULES, name.text) ? GIT_RULES[name.text] : undefined;
  // Any other word may be an alias that runs anything.
  verdicts.push(
    rule === undefined ? ask(!GIT_PLAIN.has(name.text)) : rule(rest, directory, context),
  );
  return worst(verdicts);
};

// Programs that reach another account: everything but what they are known to read needs the ask.

const GH_VALUED = new Set(["-R", "--repo"]);
const GH_READ_GROUPS = new Set(["search", "status", "browse", "help", "version", "completion"]);
const GH_READ_ACTIONS = new Set(
  "list view status diff checks watch download clone checkout get set-default".split(" "),
);

function ghGraphqlQuery(args: Words): boolean {
  if (args.some((arg) => arg.text.startsWith("--input") || arg.substituted)) return false;
  const queries = args.filter((arg) => arg.text.startsWith("query="));
  return queries.length === 1 && !/^query=@|\bmutation\b/i.test(queries[0]!.text);
}

const gh: Rule = (args) => {
  const start = firstOperand(args, GH_VALUED);
  const group = args[start]?.text;
  if (group === undefined || GH_READ_GROUPS.has(group)) return "allowed";
  const rest = args.slice(start + 1);
  if (group === "api")
    return ask(
      rest.some((arg) => arg.text === "graphql")
        ? !ghGraphqlQuery(rest)
        : !isReadOnlyGhApi(texts(rest)),
    );
  return ask(!GH_READ_ACTIONS.has(subcommand(rest, GH_VALUED)));
};

// curl's short options that take a value, which ends the cluster that holds one.
const CURL_VALUED = "AbcCdDeEFhHKmoPQrtTuUwxXyYz";
const CURL_SENDS = [
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-urlencode",
  "--data-ascii",
  "--form",
  "--form-string",
  "--json",
  "--upload-file",
  "--config",
  "--unix-socket",
  "--mail-from",
  "--mail-rcpt",
];
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function curlWordSends(word: string, next: string): boolean {
  if (word.startsWith("--")) {
    const [name = "", value] = word.split("=");
    if (name === "--request") return !READ_METHODS.has((value ?? next).toUpperCase());
    return CURL_SENDS.includes(name);
  }
  if (!isOption(word)) return false;
  for (let at = 1; at < word.length; at += 1) {
    const flag = word.charAt(at);
    if ("dFTK".includes(flag)) return true;
    if (flag === "X") return !READ_METHODS.has((word.slice(at + 1) || next).toUpperCase());
    if (CURL_VALUED.includes(flag)) return false;
  }
  return false;
}

const curl: Rule = (args) => {
  if (namesEndpoint(args)) return "message";
  return ask(
    args.some(
      (arg, index) =>
        // A substitution puts the output of a command into the request.
        arg.substituted ||
        arg.text.startsWith("@") ||
        curlWordSends(arg.text, args[index + 1]?.text ?? ""),
    ),
  );
};

const wget: Rule = (args) =>
  namesEndpoint(args)
    ? "message"
    : ask(args.some((arg) => arg.substituted || /^--(post|body|method)/.test(arg.text)));

// `host:path`, or a URL: another machine.
const isRemote = (word: ShellWord): boolean => /^[^/]*:/.test(word.text);

const always =
  (verdict: ShellVerdict): Rule =>
  () =>
    verdict;

const needsAsk = always("needs-ask");

// Allowed when the subcommand is one of the reads.
const reading =
  (reads: string, valued: ReadonlyArray<string> = []): Rule =>
  (args) =>
    ask(!reads.split(" ").includes(subcommand(args, new Set(valued))) && args.length > 0);

const AWS_VALUED = new Set(["--region", "--profile", "--output", "--query", "--color"]);

const aws: Rule = (args) => {
  if (
    hasLongFlag(
      args.filter((arg) => arg.text.length > 6),
      ["--endpoint-url"],
    )
  )
    return "needs-ask";
  const start = firstOperand(args, AWS_VALUED);
  const [service = "", operation = "", ...rest] = texts(args.slice(start));
  if (service === "s3") {
    const paths = rest.filter((word) => !isOption(word));
    if (operation === "ls" || operation === "presign") return "allowed";
    // A download only: the destination stays on this machine.
    return ask(!(["cp", "sync"].includes(operation) && !paths.at(-1)?.startsWith("s3://")));
  }
  const reads = /^(describe|list|get|head|batch-get|filter|tail|lookup|help)($|-)/;
  return ask(!(service === "" || service === "help" || reads.test(operation)));
};

const cloud: Rule = (args) => {
  const reads = ["list", "describe", "show", "get", "read", "version", "info", "help"];
  return ask(args.length > 0 && !texts(args).some((word) => reads.includes(word)));
};

const DOCKER_VALUED = new Set([
  "-H",
  "--host",
  "--context",
  "-f",
  "--file",
  "-p",
  "--project-name",
]);

const docker: Rule = (args) => {
  const words = texts(args);
  const start = firstOperand(args, DOCKER_VALUED);
  const [first = "", second = ""] = words.slice(start);
  const action = first === "compose" ? subcommand(args.slice(start + 1), DOCKER_VALUED) : first;
  const removesVolumes = hasShortFlag(args, /v/) || words.includes("--volumes");
  return ask(
    words.includes("prune") ||
      (first === "volume" && second === "rm") ||
      (action === "down" && removesVolumes) ||
      (action === "rm" && removesVolumes) ||
      ["push", "login", "logout"].includes(action) ||
      words.includes("--push") ||
      // A mounted directory or the host's privileges let the container delete what is outside it.
      (["run", "create"].includes(action) &&
        words.some((word) => /^(-v|--volume|--mount|--privileged)($|=|[/.$~])/.test(word))),
  );
};

const packageManager: Rule = (args) =>
  ask(texts(args).some((word) => /^(publish|unpublish|deprecate|dist-tag|owner)$/.test(word)));

const SHELLS_SCRIPT = /^-[a-z]*c[a-z]*$/i;

const shell: Rule = (args, context, command) => {
  const at = args.findIndex((arg) => SHELLS_SCRIPT.test(arg.text));
  if (at !== -1) {
    const script = args.slice(at + 1).find((arg) => !isOption(arg.text));
    return script === undefined ? "needs-ask" : judgeText(script.text, context);
  }
  const script = args.find((arg) => !isOption(arg.text));
  // With no script file it reads its commands from standard input.
  if (script === undefined) return ask(command.fed || hasShortFlag(args, /s/));
  return ask(script.substituted);
};

// An interpreter given code on the line or on standard input can do any of the listed things.
const interpreter =
  (inline: RegExp): Rule =>
  (args, _context, command) => {
    const code = args.findIndex((arg) => inline.test(arg.text));
    const module = args.findIndex((arg) => arg.text === "-m");
    const script = args.findIndex((arg) => arg.text !== "-" && !isOption(arg.text));
    const runsFile = (at: number) => at !== -1 && (code === -1 || at < code);
    if (runsFile(module) || runsFile(script)) return ask(args.some((arg) => arg.substituted));
    if (code === -1 && !command.fed && !args.some((arg) => arg.text === "-")) return "allowed";
    return namesEndpoint(args) ? "message" : "needs-ask";
  };

const python = interpreter(/^-[A-Za-z]*c/);
const node = interpreter(/^(-[ep]|--eval|--print)/);
const scripting = interpreter(/^-[A-Za-z]*[eE]/);

const osascript: Rule = (args, _context, command) =>
  args.some((arg) => /\b(send|Messages|Mail|Slack|WhatsApp|keystroke)\b/i.test(arg.text))
    ? "message"
    : ask(args.length > 0 || command.fed);

const find: Rule = (args, context) => {
  const verdicts: Array<ShellVerdict> = [ask(args.some((arg) => arg.text === "-delete"))];
  for (const [index, arg] of args.entries()) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(arg.text)) continue;
    const rest = args.slice(index + 1);
    const end = rest.findIndex((word) => word.text === ";" || word.text === "+");
    const run = rest.slice(0, end === -1 ? rest.length : end);
    verdicts.push(
      ["rm", "unlink"].includes(programOf(run[0]))
        ? "needs-ask"
        : judgeCommand({ words: run, fed: false, redirects: [] }, context),
    );
  }
  return worst(verdicts);
};

const MESSAGE_SENDERS = "mail mailx sendmail mutt neomutt msmtp swaks imsg".split(" ");

const DESTRUCTIVE = (
  "sudo doas su pkill killall shred mkfs shutdown reboot halt poweroff rimraf del-cli " +
  "ssh sftp telnet nc ncat netcat socat ftp lftp " +
  "vercel netlify fly flyctl heroku wrangler supabase firebase serverless sls cdk sam pulumi " +
  "ansible ansible-playbook psql mysql mariadb mongosh mongo redis-cli stripe PowerShell pwsh"
)
  .toLowerCase()
  .split(" ");

const RULES: Readonly<Record<string, Rule>> = {
  ...Object.fromEntries(MESSAGE_SENDERS.map((name) => [name, always("message")])),
  ...Object.fromEntries(DESTRUCTIVE.map((name) => [name, needsAsk])),
  rm,
  git,
  gh,
  curl,
  http: curl,
  https: curl,
  xh: curl,
  wget,
  aws,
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
  docker,
  podman: docker,
  npm: packageManager,
  pnpm: packageManager,
  yarn: packageManager,
  bun: packageManager,
  vp: packageManager,
  cargo: packageManager,
  gem: (args) => ask(subcommand(args) === "push" || subcommand(args) === "yank"),
  twine: (args) => ask(subcommand(args) === "upload"),
  scp: (args) => ask(args.some(isRemote)),
  rsync: (args) =>
    ask(args.some((arg) => isRemote(arg) || /^--(delete|remove-source-files)/.test(arg.text))),
  kill: (args) => ask(!args.some((arg) => arg.text === "-0" || arg.text === "-l")),
  launchctl: reading("list print blame"),
  systemctl: reading("status list-units list-unit-files show cat is-active is-enabled", ["--user"]),
  crontab: (args) => ask(!args.every((arg) => arg.text === "-l")),
  diskutil: reading("list info"),
  chmod: (args) => ask(hasShortFlag(args, /R/) || hasLongFlag(args, ["--recursive"])),
  chown: (args) => ask(hasShortFlag(args, /R/) || hasLongFlag(args, ["--recursive"])),
  dd: (args) => ask(args.some((arg) => arg.text.startsWith("of="))),
  truncate: needsAsk,
  find,
  sh: shell,
  bash: shell,
  zsh: shell,
  dash: shell,
  ksh: shell,
  fish: shell,
  eval: (args, context) => judgeText(texts(args).join(" "), context),
  trap: (args, context) => judgeText(args.find((arg) => !isOption(arg.text))?.text ?? "", context),
  source: (args) => ask(args.some((arg) => arg.substituted)),
  ".": (args) => ask(args.some((arg) => arg.substituted)),
  python,
  python3: python,
  node,
  deno: node,
  ruby: scripting,
  perl: scripting,
  osascript,
  awk: (args) => ask(args.some((arg) => /system\s*\(|\|\s*"/.test(arg.text))),
};

// The name a command word runs: its last segment, in lower case since a disk may ignore case.
const programOf = (word: ShellWord | undefined): string =>
  (word?.text.split("/").at(-1) ?? "").toLowerCase();

// Programs that run the command named by their own arguments, at a position their options decide.
const WRAPPERS = new Set(
  (
    "env command builtin exec nohup nice ionice time timeout gtimeout stdbuf setsid caffeinate " +
    "xargs parallel watch flock chronic busybox toybox script unbuffer npx bunx pnpm npm yarn vp bun uv mise docker podman"
  ).split(" "),
);
const STDIN_ARGUMENTS = new Set(["xargs", "parallel"]);

function wrapped(program: string, args: Words, context: Context): ShellVerdict {
  const fed: Words = STDIN_ARGUMENTS.has(program)
    ? [{ text: "$stdin", dynamic: true, substituted: true }]
    : [];
  const verdicts: Array<ShellVerdict> = ["allowed"];
  for (const [index, arg] of args.entries()) {
    // `env -S`, `watch` and `flock -c` take a whole command as one word.
    if (["env", "watch", "flock", "script"].includes(program) && /\s/.test(arg.text))
      verdicts.push(judgeText(arg.text.replace(/^(-S|--split-string=)/, ""), context));
    const name = programOf(arg);
    if (!Object.hasOwn(RULES, name)) continue;
    if (fed.length > 0 && name === "rm") return "needs-ask";
    verdicts.push(
      RULES[name]!([...args.slice(index + 1), ...fed], context, {
        words: args,
        fed: false,
        redirects: [],
      }),
    );
  }
  return worst(verdicts);
}

const RESERVED = new Set("if then elif else do while until ! { } fi done esac coproc".split(" "));
const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=(.*)$/s;
const RUN_BY_VARIABLE =
  /^(GIT_SSH_COMMAND|GIT_EXTERNAL_DIFF|GIT_PAGER|GIT_EDITOR|GIT_SEQUENCE_EDITOR|PAGER|EDITOR|VISUAL)$/;
const LOADS_CODE =
  /^(BASH_ENV|ENV|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_\w+|GIT_SSH|GIT_CONFIG\w*|GIT_EXEC_PATH)$/;

function judgeAssignment(name: string, value: string, context: Context): ShellVerdict {
  if (LOADS_CODE.test(name)) return "needs-ask";
  return RUN_BY_VARIABLE.test(name) ? judgeText(value, context) : "allowed";
}

function judgeCommand(command: ShellCommand, context: Context): ShellVerdict {
  const verdicts: Array<ShellVerdict> = [
    ask(command.redirects.some((target) => /^\/dev\/(tcp|udp)\//.test(target))),
  ];
  let start = 0;
  for (; start < command.words.length; start += 1) {
    const { text } = command.words[start]!;
    // `function name`: the body starts after the name.
    if (text === "function") {
      start += 1;
      continue;
    }
    const assigned = ASSIGNMENT.exec(text);
    if (assigned !== null) verdicts.push(judgeAssignment(assigned[1]!, assigned[2]!, context));
    else if (!RESERVED.has(text)) break;
  }
  const head = command.words[start];
  if (head === undefined) return worst(verdicts);
  const args = command.words.slice(start + 1);
  const program = programOf(head);
  // A name the shell computes can be any program.
  if (head.substituted || (head.dynamic && /[$*?{]|\[./.test(program)))
    return worst([...verdicts, "needs-ask"]);
  if (Object.hasOwn(RULES, program)) verdicts.push(RULES[program]!(args, context, command));
  if (WRAPPERS.has(program)) verdicts.push(wrapped(program, args, context));
  return worst(verdicts);
}

export function judgeAnswerShell(command: unknown, options: AnswerShellOptions = {}): ShellVerdict {
  if (typeof command !== "string") return "needs-ask";
  return judgeText(command, { options, moved: false, ownTmpdir: false, depth: 0 });
}
