/*
 * The gate's `pre-push` hook arrives through `GIT_CONFIG_*`, which a command line can still beat:
 * `--no-verify`, `git -c core.hooksPath=...`, or changing those variables for the push. Those are
 * refused before they run. Shared by the Claude hook and the Codex hook.
 */
import { isOption } from "../ahrena/answerShellWords.ts";
import { GIT_VALUED } from "../ahrena/answerShellGit.ts";
import { abbreviatesLongOption } from "../ahrena/readOnlyShell.ts";
import { splitShellSegments } from "./Adapters/claudeCdGitGuard.ts";

const ENV_ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/;
const GATE_VARIABLE = /^(GIT_CONFIG(_\w+)?|AHRENA_PUSH_GATE_\w+)$/;
// `include.path` pulls in a file that may set `core.hooksPath`.
const MOVES_HOOKS = /^(core\.hookspath|include\.path|includeif\..*\.path)$/i;
const WRAPPERS = new Set(
  "env command exec builtin sudo nohup time timeout nice ionice stdbuf setsid xargs then do else elif if while until ! {".split(
    " ",
  ),
);
const SHELLS = new Set("sh bash zsh dash".split(" "));

interface Found {
  push: boolean;
  tampered: boolean;
  vector: string | null;
}

const basename = (word: string) => word.slice(word.lastIndexOf("/") + 1);

function noteVariable(found: Found, name: string): void {
  if (GATE_VARIABLE.test(name)) found.tampered = true;
}

/** Skips assignments and wrappers such as `env` or `timeout 60`, noting what they change. */
function programIndex(words: ReadonlyArray<string>, found: Found): number {
  let wrapper = "";
  let index = 0;
  for (; index < words.length; index += 1) {
    const word = words[index]!;
    const assigned = ENV_ASSIGNMENT.exec(word)?.[1];
    if (assigned !== undefined) noteVariable(found, assigned);
    else if (WRAPPERS.has(basename(word))) wrapper = basename(word);
    else if (wrapper !== "" && (word.startsWith("-") || /^\d/.test(word))) {
      if (wrapper !== "env") continue;
      if (word === "-i" || word === "-" || word === "--ignore-environment") found.tampered = true;
      const unset = /^(?:-u|--unset=?)(.*)$/.exec(word);
      if (unset !== null) noteVariable(found, unset[1] || (words[++index] ?? ""));
    } else break;
  }
  return index;
}

function setsPushAlias(key: string, value: string): boolean {
  return (
    /^alias\./i.test(key) && /\bsend-pack\b|\bpush\b.*(--no-veri|core\.hookspath)/i.test(value)
  );
}

function readGlobalSetting(option: string, next: string, found: Found): string | null {
  const joined = option.startsWith("--config-env=");
  if (option !== "-c" && option !== "--config-env" && !joined) return null;
  const setting = joined ? option.slice("--config-env=".length) : next;
  const at = setting.indexOf("=");
  const key = at === -1 ? setting : setting.slice(0, at);
  if (setsPushAlias(key, setting.slice(at + 1))) found.vector = "a push alias that skips hooks";
  return MOVES_HOOKS.test(key)
    ? `\`git ${option.startsWith("-c") ? "-c" : "--config-env"} ${key}\``
    : null;
}

function readPush(args: ReadonlyArray<string>, override: string | null, found: Found): void {
  found.push = true;
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  if (options.some((arg) => abbreviatesLongOption(arg, ["--no-verify"]))) {
    found.vector = "`--no-verify`";
  } else if (override !== null) found.vector = override;
}

function readGit(args: ReadonlyArray<string>, found: Found): void {
  let override: string | null = null;
  let start = 0;
  for (; start < args.length && isOption(args[start]!); start += 1) {
    override = readGlobalSetting(args[start]!, args[start + 1] ?? "", found) ?? override;
    if (GIT_VALUED.has(args[start]!)) start += 1;
  }
  const name = args[start];
  const rest = args.slice(start + 1);
  if (name === "push") readPush(rest, override, found);
  if (name === "send-pack") found.vector = "`git send-pack`, which runs no hook,";
  if (name === "config") {
    const at = rest.findIndex((arg) => /^alias\./i.test(arg));
    if (at !== -1 && setsPushAlias(rest[at]!, rest[at + 1] ?? "")) {
      found.vector = "a push alias that skips hooks";
    }
  }
}

function readSimpleCommand(words: ReadonlyArray<string>, found: Found): void {
  const start = programIndex(words, found);
  const program = basename(words[start] ?? "");
  const args = words.slice(start + 1);
  if (program === "git") readGit(args, found);
  else if (program === "git-push") readPush(args, null, found);
  else if (program === "eval") readLine(args.join(" "), found);
  else if (SHELLS.has(program)) {
    const flag = args.findIndex((arg) => /^-[a-z]*c$/.test(arg));
    if (flag !== -1) readLine(args[flag + 1] ?? "", found);
  } else if (program === "unset" || program === "export" || program === "declare") {
    for (const arg of args) noteVariable(found, ENV_ASSIGNMENT.exec(arg)?.[1] ?? arg);
  }
}

function readLine(line: string, found: Found): void {
  for (const segment of splitShellSegments(line)) {
    // Backticks run what they hold, so the program word sheds them.
    const words = segment.backticked
      ? segment.words.flatMap((word) => word.split("`")).filter((word) => word !== "")
      : segment.words;
    const inner = segment.backticked ? words.findIndex((word) => basename(word) === "git") : -1;
    readSimpleCommand(inner > 0 ? words.slice(inner) : words, found);
  }
}

/** Why a command line would get a push past the gate's hook, or null when it would not. */
export function findPushGateSkip(command: string): string | null {
  const found: Found = { push: false, tampered: false, vector: null };
  readLine(command, found);
  if (found.vector !== null) return found.vector;
  return found.push && found.tampered ? "changing the variables that carry the hook" : null;
}

export function pushGateSkipReason(vector: string, check: string): string {
  return [
    `Ahrena Code refused this push: ${vector} would skip the repository's fast check.`,
    `Check: \`${check}\`.`,
    `Run \`${check}\`, fix what it reports, commit, and push without it.`,
  ].join(" ");
}

export type PushGateVerdict = {
  hookSpecificOutput?: {
    hookEventName: "PreToolUse";
    permissionDecision: "deny";
    permissionDecisionReason: string;
  };
};

/** The `PreToolUse` answer that refuses a Bash call, or nothing. Claude and Codex share the shape. */
export function pushGateVerdict(command: unknown, check: string): PushGateVerdict {
  const vector = typeof command === "string" ? findPushGateSkip(command) : null;
  return vector === null
    ? {}
    : {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: pushGateSkipReason(vector, check),
        },
      };
}
