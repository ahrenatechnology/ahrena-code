import { DESKTOP_VPN_MAX_PROFILE_BYTES, type DesktopVpnImportReason } from "@t3tools/contracts";

import {
  ALLOWED_DIRECTIVES,
  FILE_ARGUMENT_DIRECTIVES,
  OPAQUE_BLOCKS,
  PROGRAM_DIRECTIVES,
  SERVER_DIRECTIVES,
} from "./VpnDirectives.ts";

export type ProfileInspection =
  | {
      readonly _tag: "Accepted";
      readonly federated: boolean;
      readonly needsCredentials: boolean;
      /** Every server host the profile names, once each, in file order. */
      readonly remotes: ReadonlyArray<string>;
    }
  | {
      readonly _tag: "Refused";
      readonly reason: DesktopVpnImportReason;
      readonly subject: string | null;
    };

type Refusal = Extract<ProfileInspection, { readonly _tag: "Refused" }>;

interface Facts {
  directives: number;
  remotes: string[];
  federated: boolean;
  authUserPass: boolean;
}

const MAX_VERB = 4;
// The person confirms these by eye, so a profile naming more is refused, not summarised.
const MAX_REMOTES = 10;
const PLAIN_HOST = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,252}$/;
const PLAIN_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const ESCAPABLE: ReadonlySet<string> = new Set(["\\", '"', " ", "\t"]);
const PROXY_AUTH_KEYWORDS: ReadonlySet<string> = new Set(["auto", "auto-nct"]);
// Control characters other than tab: the helper refuses them in a directive or an inline block.
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f]/;

const refuse = (reason: DesktopVpnImportReason, subject: string | null = null): Refusal => ({
  _tag: "Refused",
  reason,
  subject,
});

/** A directive name that is safe to show; anything else is hidden, as the helper does. */
const printable = (name: string): string | null => (PLAIN_NAME.test(name) ? name : null);

interface Lexer {
  readonly tokens: ReadonlyArray<string>;
  readonly current: string | null;
  readonly quote: "" | '"' | "'";
  readonly escaped: boolean;
}

/** One character of OpenVPN's own line splitting. `null` is a malformed line, `"end"` a comment. */
const advance = (lexer: Lexer, char: string): Lexer | "end" | null => {
  const { tokens, current, quote, escaped } = lexer;
  if (escaped) {
    return ESCAPABLE.has(char)
      ? { ...lexer, current: (current ?? "") + char, escaped: false }
      : null;
  }
  if (char === "\\" && quote !== "'") return { ...lexer, escaped: true };
  if ((char === '"' || char === "'") && (quote === "" || quote === char)) {
    return { ...lexer, quote: quote === "" ? char : "", current: current ?? "" };
  }
  if (quote === "" && /\s/.test(char)) {
    return { ...lexer, tokens: current === null ? tokens : [...tokens, current], current: null };
  }
  if (current === null && quote === "" && (char === "#" || char === ";")) return "end";
  return { ...lexer, current: (current ?? "") + char };
};

/** Splits a line the way OpenVPN does: whitespace separates, quotes group, `#` or `;` starts a comment. */
const tokenize = (line: string): ReadonlyArray<string> | null => {
  let lexer: Lexer = { tokens: [], current: null, quote: "", escaped: false };
  for (const char of line) {
    const next = advance(lexer, char);
    if (next === null) return null;
    if (next === "end") break;
    lexer = next;
  }
  if (lexer.escaped || lexer.quote !== "") return null;
  return lexer.current === null ? lexer.tokens : [...lexer.tokens, lexer.current];
};

const checkProxyAuth = (name: string, args: ReadonlyArray<string>): Refusal | null => {
  const auth = args[2];
  return auth === undefined || PROXY_AUTH_KEYWORDS.has(auth)
    ? null
    : refuse("external-files", name);
};

const checkValue = (name: string, args: ReadonlyArray<string>): Refusal | null => {
  if (name === "script-security") {
    return args.length === 1 && (args[0] === "0" || args[0] === "1")
      ? null
      : refuse("runs-commands", name);
  }
  if (name === "verb") {
    const level = Number(args[0]);
    return args.length === 1 && Number.isInteger(level) && level >= 0 && level <= MAX_VERB
      ? null
      : refuse("unsupported-directive", name);
  }
  if (name === "setenv") {
    return /^[A-Z][A-Z0-9_]*$/.test(args[0] ?? "") && !/^(DYLD_|LD_|PATH$)/.test(args[0] ?? "")
      ? null
      : refuse("unsupported-directive", name);
  }
  if (name === "auth-federate")
    return args.length === 0 ? null : refuse("unsupported-directive", name);
  return name === "http-proxy" || name === "socks-proxy" ? checkProxyAuth(name, args) : null;
};

const checkDirective = (name: string, args: ReadonlyArray<string>): Refusal | null => {
  const shown = printable(name);
  if (PROGRAM_DIRECTIVES.has(name)) return refuse("runs-commands", shown);
  if (SERVER_DIRECTIVES.has(name) || !ALLOWED_DIRECTIVES.has(name)) {
    return refuse("unsupported-directive", shown);
  }
  if (FILE_ARGUMENT_DIRECTIVES.has(name) && args.length > 0) return refuse("external-files", shown);
  return checkValue(name, args);
};

const readDirective = (raw: string, facts: Facts): Refusal | null => {
  if (CONTROL.test(raw)) return refuse("not-a-profile");
  const tokens = tokenize(raw);
  if (tokens === null) return refuse("not-a-profile");
  const [first, ...args] = tokens;
  if (first === undefined) return null;
  const name = first.startsWith("--") ? first.slice(2) : first;
  const refusal = checkDirective(name, args);
  if (refusal !== null) return refusal;
  facts.directives += 1;
  if (name === "remote") {
    const host = args[0];
    if (host === undefined || !PLAIN_HOST.test(host)) return refuse("unsupported-directive", name);
    if (!facts.remotes.includes(host)) facts.remotes.push(host);
    if (facts.remotes.length > MAX_REMOTES) return refuse("unsupported-directive", name);
  }
  facts.federated ||= name === "auth-federate";
  facts.authUserPass ||= name === "auth-user-pass";
  return null;
};

/** Index of the line that closes `tag` after `open`, or -1. A body line starting `</` must be the exact tag. */
const closingLine = (lines: ReadonlyArray<string>, open: number, tag: string): number => {
  for (let index = open + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    if (CONTROL.test(line)) return -1;
    if (line.trimStart().startsWith("</")) return line.trim() === `</${tag}>` ? index : -1;
  }
  return -1;
};

const BLOCK_TAG = /^<(\/?)([^<>]*)>$/;

/** Handles one `<tag>` line. Returns the index to continue from, or a refusal. */
const readBlock = (
  lines: ReadonlyArray<string>,
  index: number,
  tag: { readonly closing: boolean; readonly name: string },
  facts: Facts,
): number | Refusal => {
  if (tag.name === "connection") {
    facts.directives += 1;
    return index;
  }
  if (tag.closing) return refuse("not-a-profile");
  if (!OPAQUE_BLOCKS.has(tag.name)) return refuse("unsupported-directive", printable(tag.name));
  const close = closingLine(lines, index, tag.name);
  if (close === -1) return refuse("not-a-profile");
  facts.directives += 1;
  return close;
};

const scan = (content: string): Facts | Refusal => {
  const facts: Facts = {
    directives: 0,
    remotes: [],
    federated: false,
    authUserPass: false,
  };
  const lines = content.split("\n").map((line) => line.replace(/\r$/, ""));
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!;
    const match = BLOCK_TAG.exec(raw.trim());
    const outcome =
      match === null
        ? readDirective(raw, facts)
        : readBlock(lines, index, { closing: match[1] === "/", name: match[2]! }, facts);
    if (typeof outcome === "object" && outcome !== null) return outcome;
    if (typeof outcome === "number") index = outcome;
  }
  return facts;
};

/**
 * Decides, before anything is saved, whether the helper would take this profile. The helper still
 * checks it again at connect time; this gives the person the reason in the import dialog. A refusal
 * names a directive and never an argument, so no path or secret from the file reaches the screen.
 */
export const inspectProfile = (content: string): ProfileInspection => {
  if (new TextEncoder().encode(content).length > DESKTOP_VPN_MAX_PROFILE_BYTES) {
    return refuse("too-large");
  }
  const facts = scan(content);
  if ("_tag" in facts) return facts;
  if (facts.directives === 0) return refuse("not-a-profile");
  if (facts.remotes.length === 0) return refuse("no-server");
  return {
    _tag: "Accepted",
    federated: facts.federated,
    // A federated profile's username and password are placeholders the app does not ask for.
    needsCredentials: facts.authUserPass && !facts.federated,
    remotes: facts.remotes,
  };
};

const MAX_NAME = 256;

/** The profile's name: the file's name without its folders and extension, or null when nothing is left. */
export const profileNameFromFile = (fileName: string): string | null => {
  const base = fileName.split(/[\\/]/).pop() ?? "";
  const name = base
    .replace(/\.ovpn$/i, "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  return name === "" ? null : name.slice(0, MAX_NAME);
};

const MAX_ID_BASE = 60;

/** An id the contract accepts, derived from the name and different from every id in `taken`. */
export const profileIdFor = (name: string, taken: ReadonlySet<string>): string => {
  const base =
    name
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^[^A-Za-z0-9]+/, "")
      .replace(/-+$/, "")
      .slice(0, MAX_ID_BASE) || "profile";
  let candidate = base;
  for (let suffix = 2; taken.has(candidate); suffix += 1) candidate = `${base}-${suffix}`;
  return candidate;
};
