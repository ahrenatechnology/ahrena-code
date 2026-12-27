// The rules of `answerShell.ts` for programs that run code or other commands.
import {
  ask,
  hasLongFlag,
  hasShortFlag,
  hasUnresolvedOption,
  isOption,
  programOf,
  texts,
  unreadSend,
  worst,
  type Context,
  type Rule,
  type ShellVerdict,
  type Words,
} from "./answerShellWords.ts";

const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=(.*)$/s;
const RUN_BY_VARIABLE =
  /^(GIT_SSH_COMMAND|GIT_EXTERNAL_DIFF|GIT_PAGER|GIT_EDITOR|GIT_SEQUENCE_EDITOR|GIT_ASKPASS|SSH_ASKPASS|PAGER|EDITOR|VISUAL)$/;
const LOADS_CODE =
  /^(BASH_ENV|ENV|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_\w+|GIT_SSH|GIT_CONFIG\w*|GIT_EXEC_PATH|RIPGREP_CONFIG_PATH)$/;

// The verdict of a `NAME=value` word, or null when the word is not one.
export function judgeAssignment(word: string, context: Context): ShellVerdict | null {
  const assigned = ASSIGNMENT.exec(word);
  if (assigned === null) return null;
  const [, name = "", value = ""] = assigned;
  if (LOADS_CODE.test(name)) return "needs-ask";
  return RUN_BY_VARIABLE.test(name) ? context.judgeLine(value, context) : "allowed";
}

export const assignments: Rule = (args, context) =>
  worst(args.map((arg) => judgeAssignment(arg.text, context) ?? "allowed"));

// An alias changes what a later word runs, so the lines after it cannot be read.
export const alias: Rule = (args) => ask(args.some((arg) => arg.text.includes("=")));

const STDIN_PATH = /^(-|\/dev\/(stdin|fd\/\d+))$/;

const SHELLS_SCRIPT = /^-[a-z]*c[a-z]*$/i;
const SHELL_VALUED = new Set(["-o", "+o", "-O", "+O", "--rcfile", "--init-file"]);

export const shell: Rule = (args, context, command) => {
  const at = args.findIndex((arg) => SHELLS_SCRIPT.test(arg.text));
  if (at !== -1) {
    const script = args.slice(at + 1).find((arg) => !isOption(arg.text));
    return script === undefined ? "needs-ask" : context.judgeLine(script.text, context);
  }
  for (let index = 0; index < args.length; index += 1) {
    const { text, substituted } = args[index]!;
    if (STDIN_PATH.test(text) || /^-[A-Za-z]*s/.test(text)) return unreadSend(context);
    if (SHELL_VALUED.has(text)) index += 1;
    else if (!isOption(text) && !text.startsWith("+")) return ask(substituted);
  }
  // With no script file it reads its commands from standard input.
  return command.fed ? unreadSend(context) : "allowed";
};

interface Interpreter {
  // An option that takes the code on the line.
  readonly inline: RegExp;
  // Options whose value is the next word, which is therefore not the script.
  readonly valued?: string;
  // The option that names an installed module to run, alone or with the name joined to it.
  readonly module?: RegExp;
}

// An interpreter given code on the line or on standard input can do any of the listed things; a script
// file is not opened.
function interpreter({ inline, valued = "", module }: Interpreter): Rule {
  const takesValue = new Set(valued.split(" "));
  return (args, context, command) => {
    for (let index = 0; index < args.length; index += 1) {
      const { text } = args[index]!;
      if (inline.test(text) || STDIN_PATH.test(text)) return unreadSend(context);
      const computed = () => ask(args.some((arg) => arg.substituted));
      const option = module?.exec(text)?.[0];
      if (option !== undefined) {
        // The module is a program of its own, `python -m twine` as much as `twine`.
        const name = text.slice(option.length);
        const words = args.slice(index + 1);
        const run = name === "" ? words : [{ ...args[index]!, text: name }, ...words];
        return worst([computed(), context.judgeWords(run, context)]);
      }
      if (!isOption(text) && !takesValue.has(text)) return computed();
      if (takesValue.has(text)) index += 1;
    }
    return command.fed ? unreadSend(context) : "allowed";
  };
}

export const python = interpreter({
  inline: /^-[A-Za-z]*c/,
  valued: "-X -W -Q",
  module: /^-[bBdEiIOPqsStuvx]*m/,
});
export const node = interpreter({
  inline: /^(-p?e|-p|--eval|--print)/,
  valued: "-r --require --import --loader -C --conditions",
});
export const ruby = interpreter({ inline: /^-[A-Za-z]*[eE]/, valued: "-r -I -C" });
export const perl = interpreter({ inline: /^-[A-Za-z]*[eE]/, valued: "-I -M -m" });
export const swift = interpreter({ inline: /^-e$/ });
export const php = interpreter({ inline: /^-[rRBE]/, valued: "-c -d" });
export const lua = interpreter({ inline: /^-e/, valued: "-l" });
export const rscript = interpreter({ inline: /^-e$/ });
export const tclsh = interpreter({ inline: /^-c$/ });

export const deno: Rule = (args, context, command) =>
  args.some((arg) => arg.text === "eval" || arg.text === "repl")
    ? unreadSend(context)
    : node(args, context, command);

export const osascript: Rule = (args, _context, command) =>
  args.some((arg) => /\b(send|Messages|Mail|Slack|WhatsApp|keystroke)\b/i.test(arg.text))
    ? "message"
    : ask(args.length > 0 || command.fed);

export const source: Rule = (args) =>
  ask(args.some((arg) => arg.substituted || STDIN_PATH.test(arg.text)));

export const evaluate: Rule = (args, context) =>
  context.judgeLine(texts(args[0]?.text === "--" ? args.slice(1) : args).join(" "), context);

export const trap: Rule = (args, context) =>
  context.judgeLine(args.find((arg) => !isOption(arg.text))?.text ?? "", context);

// The command `find` or `fd` runs on each match.
function judgeRun(words: Words, context: Context): ShellVerdict {
  const end = words.findIndex((word) => word.text === ";" || word.text === "+");
  const run = words.slice(0, end === -1 ? words.length : end);
  return ["rm", "unlink"].includes(programOf(run[0]))
    ? "needs-ask"
    : context.judgeWords(run, context);
}

// Tests whose next word is their value, which therefore cannot be an action.
const FIND_VALUED =
  /^-(i?name|i?path|i?regex|newer\w*|type|maxdepth|mindepth|[acm](time|min)|size|user|group|perm)$/;

export const find: Rule = (args, context) => {
  const runs = args.flatMap((arg, index) =>
    /^-(exec|execdir|ok|okdir)$/.test(arg.text) ? [judgeRun(args.slice(index + 1), context)] : [],
  );
  // The first word is the directory; a later computed one may be `-delete`.
  const actions = args.filter((_, index) => index > 0 && !FIND_VALUED.test(args[index - 1]!.text));
  return worst([
    ask(args.some((arg) => arg.text === "-delete") || hasUnresolvedOption(actions)),
    ...runs,
  ]);
};

export const fd: Rule = (args, context) => {
  const at = args.findIndex((arg) => /^(-[xX]|--exec(-batch)?)$/.test(arg.text));
  return at === -1 ? "allowed" : judgeRun(args.slice(at + 1), context);
};

// `system()`, or a pipe into or out of a command. Strings are emptied so a `"|"` is not a pipe.
const AWK_RUNS = /system\s*\(|\|&?\s*(getline|"")|\bprintf?\b[^;{}\n]*(?<!\|)\|(?!\|)/;
export const awk: Rule = (args) =>
  ask(args.some((arg) => AWK_RUNS.test(arg.text.replace(/"(\\.|[^"\\])*"/g, '""'))));

// The `e` command, after an optional address, and the `e` flag of `s///`.
const SED_COMMAND =
  /(^|[;{}\n])\s*((\d+|\$|\/(\\.|[^/\\])*\/)(\s*,\s*([+~]?\d+|\$|\/(\\.|[^/\\])*\/))?\s*!?\s*)?e($|[\s;}])/;
const SED_FLAG =
  /(^|[;{}\n\d$/])\s*!?\s*s([^\w\s\\])(\\.|(?!\2)[^\\])*\2(\\.|(?!\2)[^\\])*\2[gpiImM\d]*e/;

const SED_ADDRESS = String.raw`(\d+|\$|\/(\\.|[^/\\])*\/)`;
const SED_PRINT = new RegExp(
  String.raw`^\s*(${SED_ADDRESS}(\s*,\s*${SED_ADDRESS})?\s*!?\s*)?p\s*$`,
);

// `sed -n 'ADDRESS p' file...`: the script only prints, so what follows are files, whose paths could
// otherwise read as a script (`/tmp/e` is also "run at a line matching tmp").
export const onlyPrints = (args: Words): boolean =>
  args[0]?.text === "-n" &&
  SED_PRINT.test(args[1]?.text ?? "") &&
  args.slice(2).every((arg) => !isOption(arg.text) && !arg.splits);

export const sed: Rule = (args) =>
  ask(
    !onlyPrints(args) &&
      args.some((arg) => {
        const script = arg.text.replace(/^(--expression=|-[A-Za-z]*e)/, "");
        return SED_COMMAND.test(script) || SED_FLAG.test(script);
      }),
  );

// `!` runs a shell from an editor command, and `ex` also reads its commands from standard input.
const EDITOR_RUNS = /(^|[+:|%$\d\s])!|system\s*\(|^[+:]?term(inal)?($|\s)/;
export const editor: Rule = (args, _context, command) =>
  ask(command.fed || args.some((arg) => EDITOR_RUNS.test(arg.text)));

export const tar: Rule = (args) =>
  ask(
    hasShortFlag(args, /I/) ||
      hasLongFlag(args, ["--to-command", "--use-compress-program"]) ||
      args.some((arg) => /(^|=)exec=/.test(arg.text)),
  );

// A makefile from standard input, or one given on the line.
export const make: Rule = (args) =>
  ask(
    args.some(
      (arg, index) =>
        /^(-E|--eval($|=))/.test(arg.text) ||
        /^(-f|--(make)?file=)(-|\/dev\/stdin)$/.test(arg.text) ||
        (/^(-f|--(make)?file)$/.test(args[index - 1]?.text ?? "") && STDIN_PATH.test(arg.text)),
    ),
  );
