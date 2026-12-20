import type { ReadPolicy } from "./readRoots.ts";

// The file readers the read-only shell check lists: ls, cat, head, tail, wc, grep and rg. Each has a
// closed table of the options it accepts and what each takes. An option outside the table refuses the
// command, so an option whose arity is unknown can never move a path into a value or a value into a
// path. Long options are matched by their whole name: an abbreviation is not in the table.

type Words = ReadonlyArray<string>;

interface OptionTable {
  // Short flags that take no value, and short options that take a value or a path.
  readonly flags: string;
  readonly values: string;
  readonly paths: string;
  // `-5` style counts: digits may sit in a cluster.
  readonly digits?: boolean;
  readonly longFlags: Words;
  // Takes a value only through `--name=value`.
  readonly longOptional: Words;
  readonly longValues: Words;
  readonly longPaths: Words;
}

interface Option {
  readonly name: string;
  readonly value: string | null;
}

interface Parsed {
  readonly options: ReadonlyArray<Option>;
  readonly operands: ReadonlyArray<string>;
}

const NO_OPTIONS = {
  flags: "",
  values: "",
  paths: "",
  longFlags: [],
  longOptional: [],
  longValues: [],
  longPaths: [],
} as const satisfies OptionTable;

// The options one word holds, and how many following words it took as values.
interface Read {
  readonly options: ReadonlyArray<Option>;
  readonly took: number;
}

// One `--name[=value]` word. The value is the inline one, or the next word for an option that takes one.
function readLong(arg: string, next: string | undefined, table: OptionTable): Read | null {
  const equals = arg.indexOf("=");
  const name = equals === -1 ? arg : arg.slice(0, equals);
  const inline = equals === -1 ? null : arg.slice(equals + 1);
  if (table.longFlags.includes(name))
    return inline === null ? { options: [{ name, value: null }], took: 0 } : null;
  if (table.longOptional.includes(name)) return { options: [{ name, value: inline }], took: 0 };
  if (!table.longValues.includes(name) && !table.longPaths.includes(name)) return null;
  if (inline !== null) return { options: [{ name, value: inline }], took: 0 };
  return next === undefined ? null : { options: [{ name, value: next }], took: 1 };
}

// One `-abc` cluster: flags, then at most one option that takes the rest of the word or the next one.
function readCluster(arg: string, next: string | undefined, table: OptionTable): Read | null {
  const options: Array<Option> = [];
  for (let index = 1; index < arg.length; index += 1) {
    const letter = arg.charAt(index);
    const name = `-${letter}`;
    if (table.flags.includes(letter) || (table.digits === true && /\d/.test(letter))) {
      options.push({ name, value: null });
    } else if (table.values.includes(letter) || table.paths.includes(letter)) {
      const rest = arg.slice(index + 1);
      if (rest === "" && next === undefined) return null;
      options.push({ name, value: rest === "" ? (next ?? "") : rest });
      return { options, took: rest === "" ? 1 : 0 };
    } else {
      return null;
    }
  }
  return { options, took: 0 };
}

function parseArgs(args: Words, table: OptionTable): Parsed | null {
  const options: Array<Option> = [];
  const operands: Array<string> = [];
  let index = 0;
  let onlyOperands = false;
  while (index < args.length) {
    const arg = args[index] ?? "";
    index += 1;
    if (onlyOperands || arg === "-" || !arg.startsWith("-")) {
      operands.push(arg);
    } else if (arg === "--") {
      onlyOperands = true;
    } else {
      const next = args[index];
      const read = arg.startsWith("--")
        ? readLong(arg, next, table)
        : readCluster(arg, next, table);
      if (read === null) return null;
      options.push(...read.options);
      index += read.took;
    }
  }
  return { options, operands };
}

const named = (parsed: Parsed, ...names: Words): ReadonlyArray<Option> =>
  parsed.options.filter((option) => names.includes(option.name));

// The values of the options that name a file to read.
const pathValues = (parsed: Parsed, table: OptionTable): ReadonlyArray<string> =>
  parsed.options.flatMap((option) => {
    const isPath = option.name.startsWith("--")
      ? table.longPaths.includes(option.name)
      : table.paths.includes(option.name.slice(1));
    return isPath && option.value !== null ? [option.value] : [];
  });

interface Reads {
  // A name that is not a path is stdin: `cat -`, and a reader given no path.
  readonly stdinWithoutPath: boolean;
}

// Every path the command reads is readable; a command given no path reads the working directory, or
// stdin for a reader that falls back to it.
function readsOnly(
  paths: ReadonlyArray<string>,
  table: OptionTable,
  parsed: Parsed,
  policy: ReadPolicy,
  reads: Reads,
): boolean {
  const files = [...pathValues(parsed, table), ...paths].filter((path) => path !== "-");
  if (!files.every(policy.canRead)) return false;
  return paths.length > 0 || reads.stdinWithoutPath || policy.readsCwd;
}

function reader(table: OptionTable, reads: Reads) {
  return (args: Words, policy: ReadPolicy): boolean => {
    const parsed = parseArgs(args, table);
    return parsed !== null && readsOnly(parsed.operands, table, parsed, policy, reads);
  };
}

const LS: OptionTable = {
  ...NO_OPTIONS,
  flags: "aAbBcCdfFgGhiklmnNopqrRsStuUvxX1",
  values: "IwT",
  longFlags: [
    "--all",
    "--almost-all",
    "--human-readable",
    "--size",
    "--reverse",
    "--recursive",
    "--classify",
    "--directory",
    "--inode",
    "--kibibytes",
    "--numeric-uid-gid",
    "--literal",
    "--no-group",
    "--group-directories-first",
    "--full-time",
    "--si",
    "--hide-control-chars",
    "--show-control-chars",
  ],
  longOptional: ["--color"],
  longValues: [
    "--sort",
    "--time",
    "--format",
    "--time-style",
    "--width",
    "--ignore",
    "--hide",
    "--block-size",
  ],
};

const CAT: OptionTable = {
  ...NO_OPTIONS,
  flags: "AbeEnstTuv",
  longFlags: [
    "--show-all",
    "--number-nonblank",
    "--show-ends",
    "--number",
    "--squeeze-blank",
    "--show-tabs",
    "--show-nonprinting",
  ],
};

// `head` and `tail` take a count as `-5` or `-n 5`. `tail` has no `-f`, `-F`, `--follow` or `--retry`.
const HEAD_TAIL: OptionTable = {
  ...NO_OPTIONS,
  flags: "qvz",
  values: "nc",
  digits: true,
  longFlags: ["--quiet", "--silent", "--verbose", "--zero-terminated"],
  longValues: ["--lines", "--bytes"],
};

const WC: OptionTable = {
  ...NO_OPTIONS,
  flags: "cmlLw",
  longFlags: ["--bytes", "--chars", "--lines", "--max-line-length", "--words"],
};

// No `-r`, `-R`, `--recursive` or `--dereference-recursive`: rg is the recursive search, and it skips
// hidden and ignored files. No `-D` or `--devices`. `-d` and `--directories` are listed to be checked:
// only `read` and `skip` do not recurse.
const GREP: OptionTable = {
  ...NO_OPTIONS,
  flags: "abcEFGHhIiLlnoPqsTUvwxyz",
  values: "emABCd",
  paths: "f",
  digits: true,
  longFlags: [
    "--extended-regexp",
    "--fixed-strings",
    "--basic-regexp",
    "--perl-regexp",
    "--ignore-case",
    "--no-ignore-case",
    "--word-regexp",
    "--line-regexp",
    "--invert-match",
    "--count",
    "--files-with-matches",
    "--files-without-match",
    "--line-number",
    "--with-filename",
    "--no-filename",
    "--only-matching",
    "--quiet",
    "--silent",
    "--no-messages",
    "--text",
    "--null",
    "--null-data",
    "--initial-tab",
    "--byte-offset",
  ],
  longOptional: ["--color", "--colour"],
  longValues: [
    "--regexp",
    "--max-count",
    "--after-context",
    "--before-context",
    "--context",
    "--include",
    "--exclude",
    "--exclude-dir",
    "--label",
    "--binary-files",
    "--directories",
  ],
  longPaths: ["--file", "--exclude-from"],
};

// No `-L` or `--follow` (they follow links out of the roots), `-z` or `--search-zip` (they run a
// decompressor), `--pre` or `--ignore-file`. No `--hidden` (`-.`), `-u`, `--unrestricted` or
// `--no-ignore*`: rg skips hidden and gitignored files, and the check keeps it that way.
const RG: OptionTable = {
  ...NO_OPTIONS,
  flags: "iSsnNlcovwxFHIhqaPU0",
  values: "etTgmABCjMrd",
  paths: "f",
  longFlags: [
    "--ignore-case",
    "--smart-case",
    "--case-sensitive",
    "--line-number",
    "--no-line-number",
    "--count",
    "--count-matches",
    "--files-with-matches",
    "--files-without-match",
    "--only-matching",
    "--invert-match",
    "--word-regexp",
    "--line-regexp",
    "--fixed-strings",
    "--files",
    "--column",
    "--heading",
    "--no-heading",
    "--with-filename",
    "--no-filename",
    "--text",
    "--quiet",
    "--multiline",
    "--pcre2",
    "--stats",
    "--no-messages",
    "--null",
    "--json",
    "--no-config",
    "--trim",
    "--vimgrep",
  ],
  longOptional: [],
  longValues: [
    "--regexp",
    "--glob",
    "--iglob",
    "--type",
    "--type-not",
    "--max-count",
    "--after-context",
    "--before-context",
    "--context",
    "--max-depth",
    "--replace",
    "--threads",
    "--max-columns",
    "--color",
  ],
  longPaths: ["--file"],
};

const GREP_PATTERN_OPTIONS = ["-e", "-f", "--regexp", "--file"];
const NON_RECURSIVE_DIRECTORIES = new Set(["read", "skip"]);

function isReadOnlyGrep(args: Words, policy: ReadPolicy): boolean {
  const parsed = parseArgs(args, GREP);
  if (parsed === null) return false;
  if (
    !named(parsed, "-d", "--directories").every((o) => NON_RECURSIVE_DIRECTORIES.has(o.value ?? ""))
  )
    return false;
  const hasPattern = named(parsed, ...GREP_PATTERN_OPTIONS).length > 0;
  if (!hasPattern && parsed.operands.length === 0) return false;
  const paths = hasPattern ? parsed.operands : parsed.operands.slice(1);
  return readsOnly(paths, GREP, parsed, policy, { stdinWithoutPath: true });
}

// A glob given to rg that does not start with `!` is a whitelist, and a whitelist overrides the hidden
// and ignore filters: `rg -g .env foo` searches `.env`. Only an exclusion keeps those filters.
const RG_GLOB_OPTIONS = ["-g", "--glob", "--iglob"];

// The first word of rg is the pattern unless `-e`, `-f`, `--regexp`, `--file` or `--files` is given.
function isReadOnlyRg(args: Words, policy: ReadPolicy): boolean {
  const parsed = parseArgs(args, RG);
  if (parsed === null) return false;
  if (!named(parsed, ...RG_GLOB_OPTIONS).every((o) => (o.value ?? "").startsWith("!")))
    return false;
  const noPattern = named(parsed, ...GREP_PATTERN_OPTIONS, "--files").length > 0;
  if (!noPattern && parsed.operands.length === 0) return false;
  const paths = noPattern ? parsed.operands : parsed.operands.slice(1);
  // A search starts at the working directory when no path is given.
  if ((paths.length > 0 ? paths : ["."]).some(policy.isDirectoryOutsideGit)) return false;
  return readsOnly(paths, RG, parsed, policy, { stdinWithoutPath: false });
}

export const FILE_COMMANDS: ReadonlyMap<string, (args: Words, policy: ReadPolicy) => boolean> =
  new Map([
    ["ls", reader(LS, { stdinWithoutPath: false })],
    ["cat", reader(CAT, { stdinWithoutPath: true })],
    ["head", reader(HEAD_TAIL, { stdinWithoutPath: true })],
    ["tail", reader(HEAD_TAIL, { stdinWithoutPath: true })],
    ["wc", reader(WC, { stdinWithoutPath: true })],
    ["grep", isReadOnlyGrep],
    ["rg", isReadOnlyRg],
  ]);
