// The `git` rule of `answerShell.ts`.
// oxlint-disable effecttsgo/node-builtin-import -- A synchronous judgement inside a tool-call hook.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ask,
  firstOperand,
  hasLongFlag,
  hasShortFlag,
  hasUnresolvedOption,
  isOption,
  subcommand,
  texts,
  worst,
  type Context,
  type Rule,
  type ShellVerdict,
  type Words,
} from "./answerShellWords.ts";
import { abbreviatesLongOption } from "./readOnlyShell.ts";

export const GIT_VALUED = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
]);

const GIT_PLAIN = new Set(
  (
    "status log show diff add commit merge cherry-pick revert init blame " +
    "ls-files ls-remote rev-parse rev-list describe shortlog cat-file merge-base name-rev " +
    "for-each-ref show-ref symbolic-ref mv apply am count-objects whatchanged archive version help " +
    "format-patch range-diff check-ignore check-attr"
  ).split(" "),
);

// Subcommands where one flag discards or publishes, so a computed word that may be a flag asks.
const DISCARDING = new Set(
  "push checkout switch restore reset clean branch tag stash reflog worktree rm submodule config rebase remote".split(
    " ",
  ),
);
// Those whose first operand is itself a subcommand.
const NESTED = new Set(["stash", "reflog", "worktree", "remote", "submodule"]);

// The names `checkout` may take for a branch unseen. A name added here is allowed without an ask.
const TRUNK_BRANCHES = new Set("main master trunk develop".split(" "));
// The targets a push asks for. A name added here is held.
const PUSH_PROTECTED = new Set([
  ...TRUNK_BRANCHES,
  ..."gh-pages production prod staging deploy release".split(" "),
]);
const isPushProtected = (name: string): boolean =>
  PUSH_PROTECTED.has(name) || name.startsWith("release/");

// Pushing a version tag starts a release.
const VERSION = /^v?\d+(\.\d+)+/;
const TAG_REF = /^(refs\/)?tags\//;

// The branch the remote calls its default, when the repository recorded one.
function recordedDefault(directory: string | null, remote: string): string | null {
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

// Options that undo a dry run or take the next word, which may then be the `-n`.
const PUSH_UNDOES_DRY_RUN = ["--no-dry-run", "--push-option", "--repo", "--receive-pack", "--exec"];

// A push goes through only when the line itself names a remote and, for every ref, a destination
// that is not the default branch.
function gitPush(args: Words, directory: string | null): ShellVerdict {
  const dryRun =
    args.some((arg) => arg.text === "--dry-run" || arg.text === "-n") &&
    !hasLongFlag(args, PUSH_UNDOES_DRY_RUN) &&
    !args.some((arg) => /^-[A-Za-z]*o/.test(arg.text));
  if (dryRun) return "allowed";
  if (args.some((arg) => isOption(arg.text) && !PUSH_HARMLESS.has(arg.text))) return "needs-ask";
  const [remote, ...refs] = args.filter((arg) => !isOption(arg.text));
  if (remote === undefined || refs.length === 0 || [remote, ...refs].some((word) => word.dynamic))
    return "needs-ask";
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(remote.text)) return "needs-ask";
  const recorded = recordedDefault(directory, remote.text);
  return ask(
    refs.some((ref) => {
      if (ref.text.startsWith("+") || ref.text.startsWith(":") || ref.text.includes("*"))
        return true;
      // `tag <name>` pushes a tag.
      const sides = ref.text.split(":");
      if (ref.text === "tag" || sides.some((side) => TAG_REF.test(side) || VERSION.test(side)))
        return true;
      const target = ref.text.slice(ref.text.indexOf(":") + 1).replace(/^(refs\/)?heads\//, "");
      return (
        target === "" ||
        target === "HEAD" ||
        target === "@" ||
        target.startsWith("refs/") ||
        isPushProtected(target) ||
        target === recorded
      );
    }),
  );
}

// Settings whose value git runs as a command.
const GIT_RUNS =
  /^(alias\..+|sequence\.editor|core\.(hookspath|sshcommand|fsmonitor|pager|editor)|.+\.(command|program|cmd|textconv|clean|smudge|driver|helper))$/i;

// The only other settings a line may set for one command: none of them runs, fetches or publishes.
const GIT_INERT =
  /^(user\.(name|email)|color\..+|advice\..+|log\..+|status\..+|column\..+|core\.(quotepath|autocrlf|abbrev)|init\.defaultbranch|commit\.(gpgsign|verbose)|tag\.gpgsign|format\.pretty|diff\.(noprefix|renames|algorithm|context)|merge\.conflictstyle|pull\.rebase|rebase\.(autostash|autosquash)|safe\.directory|gc\.auto|branch\.sort)$/i;

function gitSetting(key: string, value: string | undefined, context: Context): ShellVerdict {
  if (!GIT_RUNS.test(key) || value === undefined) return "allowed";
  if (/^core\.hookspath$/i.test(key)) return "needs-ask";
  const alias = /^alias\./i.test(key) && !value.startsWith("!");
  return context.judgeLine(alias ? `git ${value}` : value.replace(/^!/, ""), context);
}

// `key=value` given to one command with `-c`.
function gitOverride(setting: string, context: Context): ShellVerdict {
  const at = setting.indexOf("=");
  const key = at === -1 ? setting : setting.slice(0, at);
  if (GIT_INERT.test(key)) return "allowed";
  if (!GIT_RUNS.test(key)) return "needs-ask";
  return gitSetting(key, at === -1 ? undefined : setting.slice(at + 1), context);
}

// Settings that decide where a push goes, or that pull in a file of further settings.
const REDIRECTS_PUSH = /^(remote|url|push|include|includeif)(\.|$)/i;
const CONFIG_VALUED = new Set(["-f", "--file", "--type", "--default", "--blob", "--comment"]);

// The key and value operands of a `config` call, and whether it writes.
function configCall(args: Words) {
  const operands = texts(args).filter(
    (word, index) => !isOption(word) && !CONFIG_VALUED.has(args[index - 1]?.text ?? ""),
  );
  const verb = /^(set|unset|rename-section|remove-section|edit|get|list)$/.test(operands[0] ?? "")
    ? operands.shift()!
    : "";
  const flagged = hasLongFlag(args, [
    "--unset",
    "--unset-all",
    "--add",
    "--replace-all",
    "--rename-section",
    "--remove-section",
  ]);
  const reads = verb === "get" || verb === "list" || args.some((a) => /^--get|^-l$/.test(a.text));
  const writes = !reads && (flagged || /set|remove|rename|edit/.test(verb) || operands.length > 1);
  return { operands, writes };
}

function gitConfig(args: Words, context: Context): ShellVerdict {
  const { operands, writes } = configCall(args);
  if (writes && operands.slice(0, 2).some((word) => REDIRECTS_PUSH.test(word))) return "needs-ask";
  const at = args.findIndex((arg) => GIT_RUNS.test(arg.text));
  return at === -1 ? "allowed" : gitSetting(args[at]!.text, args[at + 1]?.text, context);
}

// `git checkout <word>` switches to a branch or discards a path, and only the directory can tell. Where
// it cannot be read, only a trunk branch name is taken for a branch.
function gitCheckout(args: Words, directory: string | null): ShellVerdict {
  if (
    hasShortFlag(args, /[fpB]/) ||
    hasLongFlag(args, ["--force", "--ours", "--theirs", "--patch", "--pathspec-from-file"]) ||
    args.some((arg) => arg.text === "--" || arg.text === ".")
  )
    return "needs-ask";
  if (hasShortFlag(args, /b/) || hasLongFlag(args, ["--orphan"])) return "allowed";
  const operands = args.filter((arg) => !isOption(arg.text));
  // A pattern or `:/` names paths, never a branch.
  if (operands.length > 1 || operands.some((o) => o.dynamic || /[*?[]|^:/.test(o.text)))
    return "needs-ask";
  const readable = directory !== null && NodeFS.existsSync(directory);
  return ask(
    operands.some(({ text }) =>
      readable
        ? NodeFS.existsSync(NodePath.resolve(directory, text))
        : text !== "-" && !TRUNK_BRANCHES.has(text),
    ),
  );
}

// A command rebase runs after each commit, in every spelling of `--exec`.
function gitRebase(args: Words, context: Context): ShellVerdict {
  const verdicts = args.map((arg, index) => {
    const short = /^-[A-Za-z]*x(.*)$/s.exec(arg.text);
    const long = abbreviatesLongOption(arg.text, ["--exec"]);
    if (short === null && !long) return "allowed";
    const equals = arg.text.indexOf("=");
    const joined = long ? (equals === -1 ? "" : arg.text.slice(equals + 1)) : short![1]!;
    return context.judgeLine(joined || (args[index + 1]?.text ?? ""), context);
  });
  return worst(verdicts);
}

function gitClean(args: Words): ShellVerdict {
  // The word after `-e` is a pattern, whatever it looks like.
  const flags = args.filter(
    (_, index) => !/^(-[A-Za-z]*e|--exclude)$/.test(args[index - 1]?.text ?? ""),
  );
  const dryRun =
    flags.some((arg) => /^-[A-Za-df-mo-z]*n/.test(arg.text)) || hasLongFlag(flags, ["--dry-run"]);
  return ask(!dryRun || hasLongFlag(args, ["--no-dry-run"]));
}

function gitClone(args: Words, context: Context): ShellVerdict {
  const verdicts = args.map((arg, index) => {
    if (/^-u/.test(arg.text)) return "needs-ask";
    const joined = /^(?:-c|--config=)(.+)$/s.exec(arg.text)?.[1];
    if (joined !== undefined) return gitOverride(joined, context);
    return arg.text === "-c" || arg.text === "--config"
      ? gitOverride(args[index + 1]?.text ?? "", context)
      : "allowed";
  });
  return worst(verdicts);
}

// A leading `+` or `--force` lets a fetch overwrite a local branch.
const gitFetch = (args: Words): ShellVerdict =>
  ask(
    args.some((arg) => arg.text.startsWith("+")) ||
      ((hasShortFlag(args, /f/) || hasLongFlag(args, ["--force"])) &&
        args.some((arg) => arg.text.includes(":"))),
  );

const GIT_RULES: Readonly<
  Record<string, (args: Words, directory: string | null, context: Context) => ShellVerdict>
> = {
  push: gitPush,
  checkout: gitCheckout,
  switch: (args) =>
    ask(
      hasShortFlag(args, /[fC]/) ||
        hasLongFlag(args, ["--force", "--discard-changes", "--force-create"]),
    ),
  restore: (args) =>
    ask(
      !(hasShortFlag(args, /S/) || hasLongFlag(args, ["--staged"])) ||
        hasShortFlag(args, /W/) ||
        hasLongFlag(args, ["--worktree", "--no-staged"]),
    ),
  reset: (args) => ask(hasLongFlag(args, ["--hard", "--merge", "--keep"])),
  clean: gitClean,
  branch: (args) => ask(hasShortFlag(args, /[DMCf]/) || hasLongFlag(args, ["--force"])),
  tag: (args) => ask(hasShortFlag(args, /[df]/) || hasLongFlag(args, ["--delete", "--force"])),
  stash: (args) => ask(["drop", "clear"].includes(subcommand(args))),
  reflog: (args) => ask(["expire", "delete"].includes(subcommand(args))),
  worktree: (args) =>
    ask(
      subcommand(args) === "remove" && (hasShortFlag(args, /f/) || hasLongFlag(args, ["--force"])),
    ),
  rm: (args) => ask(hasShortFlag(args, /f/) || hasLongFlag(args, ["--force"])),
  rebase: (args, _directory, context) => gitRebase(args, context),
  submodule: (args) =>
    ask(
      !["status", "init", "update", "add", "sync", "summary"].includes(subcommand(args)) ||
        hasShortFlag(args, /f/) ||
        hasLongFlag(args, ["--force"]),
    ),
  config: (args, _directory, context) => gitConfig(args, context),
  remote: (args) => ask(["add", "set-url"].includes(subcommand(args))),
  fetch: gitFetch,
  pull: gitFetch,
  clone: (args, _directory, context) => gitClone(args, context),
  // `-O` opens the matches in a program the line names.
  grep: (args) =>
    ask(
      args.some((arg) => /^-[A-Za-z]*O/.test(arg.text)) ||
        hasLongFlag(args, ["--open-files-in-pager"]),
    ),
};

// Options that name a program to run, or the `ext::` transport that is one.
const namesProgram = (name: string, args: Words): boolean =>
  args.some((arg) => arg.text.startsWith("ext::")) ||
  hasLongFlag(args, ["--upload-pack", "--receive-pack"]) ||
  (["ls-remote", "archive", "push"].includes(name) && hasLongFlag(args, ["--exec"]));

export const git: Rule = (args, context) => {
  const start = firstOperand(args, GIT_VALUED);
  let directory = context.moved ? null : (context.options.cwd ?? null);
  const verdicts: Array<ShellVerdict> = [];
  for (let index = 0; index < start; index += 1) {
    const option = args[index]!.text;
    const value = args[index + 1]?.text ?? "";
    if (option === "-C") directory = NodePath.resolve(directory ?? "/", value);
    if (option === "-c") verdicts.push(gitOverride(value, context));
    if (option.startsWith("--exec-path=") || option.startsWith("--config-env"))
      verdicts.push("needs-ask");
    if (GIT_VALUED.has(option)) index += 1;
  }
  const name = args[start];
  if (name === undefined) return worst(verdicts);
  const rest = args.slice(start + 1);
  if (namesProgram(name.text, rest)) return "needs-ask";
  if (DISCARDING.has(name.text) && hasUnresolvedOption(rest)) return "needs-ask";
  if (NESTED.has(name.text) && rest[firstOperand(rest)]?.dynamic) return "needs-ask";
  const rule = Object.hasOwn(GIT_RULES, name.text) ? GIT_RULES[name.text] : undefined;
  // Any other word may be an alias that runs anything.
  verdicts.push(
    rule === undefined ? ask(!GIT_PLAIN.has(name.text)) : rule(rest, directory, context),
  );
  return worst(verdicts);
};

// Subcommands that create or move files at a path the line names.
const WRITES_PATH = new Set("mv clone init worktree format-patch archive bundle".split(" "));

/**
 * The words of a `git` call that may name a file it writes. Other calls change the repository they
 * run in, and a commit message is text, not a path.
 */
export function gitWritten(args: Words): ReadonlyArray<string> {
  const start = firstOperand(args, GIT_VALUED);
  const name = args[start]?.text ?? "";
  const rest = args.slice(start + 1);
  const writes =
    WRITES_PATH.has(name) ||
    hasLongFlag(rest, ["--output"]) ||
    (name === "config" && configCall(rest).writes);
  return writes ? texts(rest) : [];
}
