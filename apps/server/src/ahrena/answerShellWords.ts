// What the rules of `answerShell.ts` share: the verdict, the word helpers and the one structural
// predicate on a word the parser cannot resolve.
import type { ProtectedPathOptions } from "./protectedPaths.ts";
import { abbreviatesLongOption, type ShellCommand, type ShellWord } from "./readOnlyShell.ts";

// "agent" starts or addresses another agent and "environment" reaches another machine's link.
export type ShellVerdict = "allowed" | "needs-ask" | "message" | "agent" | "environment";

export interface AnswerShellOptions extends ProtectedPathOptions {
  // Ahrena's scratch folder; a working directory directly below it is the chat's scratchpad.
  readonly scratchRoot?: string | undefined;
  readonly tmpDirs?: ReadonlyArray<string> | undefined;
}

export interface Context {
  readonly options: AnswerShellOptions;
  // The whole command text the call carries.
  readonly line: string;
  // The line changes directory, so a relative path names nothing known.
  readonly moved: boolean;
  // Where its `cd`s lead, so a relative word is judged there too.
  readonly movedTo?: string | undefined;
  // The line sets TMPDIR, so `$TMPDIR` is not the temporary directory.
  readonly ownTmpdir: boolean;
  // The line creates a link, so a path may lead elsewhere by the time it is used.
  readonly links: boolean;
  readonly depth: number;
  // Collects the written words that name a file `names` matches, in place of the protected-file ask.
  readonly writesNaming?: {
    readonly names: (word: string, options: ProtectedPathOptions) => boolean;
    readonly found: Array<string>;
  };
  readonly judgeLine: (line: string, context: Context) => ShellVerdict;
  readonly judgeWords: (words: Words, context: Context) => ShellVerdict;
}

export type Words = ReadonlyArray<ShellWord>;
export type Rule = (args: Words, context: Context, command: ShellCommand) => ShellVerdict;

// The ones no ask lifts come first.
const BY_SEVERITY = ["message", "environment", "agent", "needs-ask"] as const;

export const worst = (verdicts: ReadonlyArray<ShellVerdict>): ShellVerdict =>
  BY_SEVERITY.find((verdict) => verdicts.includes(verdict)) ?? "allowed";

export const ask = (needed: boolean): ShellVerdict => (needed ? "needs-ask" : "allowed");

export const always =
  (verdict: ShellVerdict): Rule =>
  () =>
    verdict;

export const texts = (args: Words): ReadonlyArray<string> => args.map((arg) => arg.text);

export const isOption = (word: string): boolean => word.startsWith("-") && word.length > 1;

export const hasShortFlag = (args: Words, flags: RegExp): boolean =>
  args.some((arg) => /^-[A-Za-z0-9]+$/.test(arg.text) && flags.test(arg.text.slice(1)));

export const hasLongFlag = (args: Words, names: ReadonlyArray<string>): boolean =>
  args.some((arg) => abbreviatesLongOption(arg.text, names));

// The first word that is not an option or the value of one of `valued`.
export function firstOperand(args: Words, valued: ReadonlySet<string> = new Set()): number {
  let index = 0;
  while (index < args.length && isOption(args[index]!.text))
    index += valued.has(args[index]!.text) ? 2 : 1;
  return index;
}

export const subcommand = (args: Words, valued?: ReadonlySet<string>): string =>
  args[firstOperand(args, valued)]?.text ?? "";

// Options whose value is free text or a file name, so a variable there cannot turn into a flag.
const TAKES_TEXT = /^(-[omHAbc]|--output|--message|--header)$/;

// True when a computed word may turn out to be an option. A quoted variable stays one plain word, and
// a value joined to a named option (`--jq=$x`) cannot rename it.
export const hasUnresolvedOption = (args: Words): boolean =>
  args.some(
    (word, index) =>
      word.dynamic &&
      !/^(--[\w-]+=|-[Hom])/.test(word.text) &&
      (/^[-{]/.test(word.text) || (word.splits === true && word.text.startsWith("$"))) &&
      !TAKES_TEXT.test(args[index - 1]?.text ?? ""),
  );

// An endpoint that delivers a message in the name of whoever holds the credential.
export const MESSAGE_ENDPOINT =
  /slack\.com\/api\/(chat\.(post|schedule|update|me)|files\.)|hooks\.slack\.com|discord(app)?\.com\/api\/(v\d+\/)?(webhooks|channels\/[^/]+\/messages)|api\.telegram\.org\/bot[^/]*\/send|gmail\.googleapis\.com\/[^"' ]*\/send|api\.(sendgrid|mailgun|twilio|postmarkapp|resend)\.|graph\.microsoft\.com\/[^"' ]*(sendMail|messages)/i;

// The verdict of a call that sends data this guard cannot follow: a message when the command text
// names a messaging endpoint anywhere, such as in a variable the call reads.
export const unreadSend = (context: Context): ShellVerdict =>
  MESSAGE_ENDPOINT.test(context.line) ? "message" : "needs-ask";

// The name a command word runs: its last segment, in lower case since a disk may ignore case,
// without zsh's `=` or a package's `@version`.
export function programOf(word: ShellWord | undefined): string {
  const text = (word?.text ?? "").toLowerCase();
  if (/^@slack\/cli(@|$)/.test(text)) return "slack";
  return (text.split("/").at(-1) ?? "").replace(/^=/, "").replace(/(?<=.)@.*$/, "");
}
