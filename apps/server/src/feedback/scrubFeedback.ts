import {
  CREDENTIAL_URL,
  EMAIL,
  JWT,
  looksRandom,
  RANDOM_RUN_LENGTH,
  TOKEN_PREFIX,
} from "../sensitiveText.ts";

const FEEDBACK_TEXT_MAX_CHARS = 300;

const REDACTED = "[redacted]";

const escapeRegExp = (value: string) => value.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

// Where an absolute path starts: `/a/`, `~/` or `~\`, `file://`, a drive, UNC, or a redacted known
// prefix.
const pathStart = (outside: string) =>
  String.raw`(?:/[^${outside}/]*/|~[\\/]|file://|[A-Za-z]:[\\/]|\\\\|\[redacted\][\\/])`;
// A path inside quotes, spaces included, up to the quote that opened it.
const QUOTED_PATH = new RegExp(
  ['"', "'", "\\x60"]
    .map((quote) => String.raw`${quote}${pathStart(`${quote}\n`)}[^${quote}\n]*${quote}`)
    .join("|"),
  "gu",
);
// Where an unquoted path starts: `/a/b`, `~/` or `~\`, `file://`, a drive, `\\host\`, or a
// redacted known prefix followed by a separator. URLs, `3/10`, `and/or` and one-segment `/compact`
// do not start one. The first segment cannot hold a space, or `/mcp /compact` would read as a path.
const PATH_START = [
  String.raw`\[redacted\](?=://|[\\/])(?:://)?`,
  String.raw`(?<![\w.:/~-])/[^\s/\\"'\x60<>(){},;:|]+/(?=\S)`,
  String.raw`(?<![\w~-])~[\\/]`,
  String.raw`\bfile://`,
  String.raw`\b[A-Za-z]:[\\/]`,
  String.raw`(?<![\w\\])\\\\[^\s\\/]+\\`,
].join("|");
// Where a path ends is unknowable (names hold spaces and `. `), so the rest of its line goes too.
const PATH = new RegExp(String.raw`(?:${PATH_START})[^\n]*`, "gu");
// Runs last: a long run that already holds a redaction goes whole, whatever is left of it.
const LONG_RUN = /(?:[A-Za-z0-9_+=-]|\[redacted\])+/gu;

/** Replaces the union of what the patterns and values match, so overlaps redact whole. */
const redactAll = (text: string, patterns: ReadonlyArray<RegExp>) => {
  const spans = patterns
    .flatMap((pattern) =>
      Array.from(text.matchAll(pattern), (match) => [match.index, match.index + match[0].length]),
    )
    .sort(([a = 0], [b = 0]) => a - b);
  let result = "";
  let at = 0;
  for (const [start = 0, end = 0] of spans) {
    if (start < at) {
      at = Math.max(at, end);
      continue;
    }
    result += `${text.slice(at, start)}${REDACTED}`;
    at = end;
  }
  return result + text.slice(at);
};

/**
 * Removes anything shaped like a secret, email address, or URL with credentials,
 * values the server knows are private to this caller, then file paths, and caps
 * the result at `maxChars` characters. `cut` says whether any text was dropped
 * to fit, by the scan window or the cap.
 */
export function scrubFeedbackText(
  text: string,
  sensitive: ReadonlyArray<string>,
  maxChars = FEEDBACK_TEXT_MAX_CHARS,
): { readonly text: string; readonly cut: boolean } {
  // Bounds the scrubbing cost; the margin keeps a secret that crosses the cap whole.
  const window = maxChars * 4;
  let scrubbed = "";
  let next: string | undefined;
  let count = 0;
  for (const char of text) {
    if (count++ === window) {
      next = char;
      break;
    }
    scrubbed += char;
  }
  // Every pattern below stays within one line, so only a match in the line the window cut can
  // reach past it. No pattern saw that line's rest, so none of the line is kept.
  if (next !== undefined && next !== "\n") {
    scrubbed = `${scrubbed.slice(0, scrubbed.lastIndexOf("\n") + 1)}${REDACTED}`;
  }
  // Values under three characters would redact ordinary words. A value that holds line breaks is
  // matched line by line, every line however short, so no known value can match across lines.
  const known = [
    ...new Set(
      sensitive
        .map((value) => value.trim())
        .filter((value) => value.length >= 3)
        .flatMap((value) => value.split("\n").map((line) => line.trim()))
        .filter((line) => line.length > 0),
    ),
  ].map((value) => new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(value)}(?![A-Za-z0-9_])`, "gu"));
  // Secrets and known values on the original text, before either can break the other's match.
  scrubbed = redactAll(scrubbed, [CREDENTIAL_URL, TOKEN_PREFIX, JWT, EMAIL, ...known])
    .replaceAll(QUOTED_PATH, (quoted) => `${quoted[0]}${REDACTED}${quoted[0]}`)
    .replaceAll(PATH, REDACTED)
    .replaceAll(LONG_RUN, (run) =>
      run.length >= RANDOM_RUN_LENGTH && (run.includes(REDACTED) || looksRandom(run))
        ? REDACTED
        : run,
    );
  const chars = Array.from(scrubbed);
  return {
    text: chars.slice(0, maxChars).join(""),
    cut: next !== undefined || chars.length > maxChars,
  };
}

export const scrubFeedback = (
  text: string,
  sensitive: ReadonlyArray<string>,
  maxChars = FEEDBACK_TEXT_MAX_CHARS,
): string => scrubFeedbackText(text, sensitive, maxChars).text;
