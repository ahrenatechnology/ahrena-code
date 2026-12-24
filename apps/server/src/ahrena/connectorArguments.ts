// The arguments of a connector `query` or `fetch`. Both verbs can also write, so a call named for
// one is a read only when what it is given asks for no change. Judged by shape, failing closed: a
// phrase that opens like a statement and writes, or holds a write word, is refused. A function with
// side effects is not seen.

// Where a statement can start: the text's start, a separator, a new line or a closed comment.
const STATEMENT_START = String.raw`(?:^|[;(\n\r]|\*\/)[^\S\n\r]*`;

const MUTATING_STATEMENT = new RegExp(
  STATEMENT_START +
    String.raw`(?:(?:insert|update|delete|merge|upsert|create|drop|alter|truncate|rename|grant|revoke|exec|execute|vacuum|reindex|cluster|refresh|lock|set|reset|attach|detach|pragma)\b|replace\b(?!\s*\()|call\s+[\w."]+\s*\(|copy\s+[\w."]+\s*(?:\(|from\b|to\b)|comment\s+on\b|load\s+(?:data|xml|extension)\b|do\s*(?:\$|'|language\b))`,
  "i",
);
// A statement that can go on to write without a separator (`SELECT 1 DELETE FROM a`, `MATCH (n)
// DETACH DELETE n`), and the words that do it. Judged on the text without its literals.
const OPENS_STATEMENT = new RegExp(
  `${STATEMENT_START}(?:select|with|explain|begin|declare|if|while|print|waitfor|return|match|optional|unwind|foreach|call|load|start|cypher|profile|use|from|values|table)\\b`,
  "i",
);
const WRITE_WORD =
  /\b(?:(?:insert|update|delete|merge|upsert|truncate|drop|alter|create|into|set|remove|exec|execute|grant|revoke|rename|attach|detach|vacuum|reindex)\b|replace\b(?!\s*\())/i;
const GRAPHQL_MUTATION = /(?:^|[;(){},\n\r]|\*\/)[^\S\n\r]*mutation\b\s*(?:\w+\s*)?[({@]/i;

// String literals, quoted identifiers and comments. Each captures its closer, so an unterminated one
// is kept and hides nothing; `/*!` is left too, as MySQL runs it. A closer is optional in every
// pattern so that no start is scanned twice.
const BLOCK_COMMENT = String.raw`\/\*(?!M?!)[^*]*(?:\*(?!\/)[^*]*)*(\*\/)?`;
const BRACKETED_NAME = String.raw`(\[)\w+\]`;
const BACKTICKED = "`[^`]*(`?)";
const PLAIN_QUOTES = String.raw`'[^']*('?)|"[^"]*("?)`;
const ESCAPED_QUOTES = String.raw`'[^'\\]*(?:\\[\s\S][^'\\]*)*('?)|"[^"\\]*(?:\\[\s\S][^"\\]*)*("?)`;
// `--` also draws a Cypher relationship, so only a spaced one away from a pattern is surely a
// comment.
const SURE_LINE_COMMENT = String.raw`(--)(?<![)\]<]\s*--)(?=\s|$)(?!\s*[([>])[^\n\r]*`;
const ANY_LINE_COMMENT = String.raw`(--|#|\/\/)[^\n\r]*`;
const SQL_LINE_COMMENT = String.raw`(--)[^\n\r]*`;
const CYPHER_LINE_COMMENT = String.raw`(\/\/)[^\n\r]*|${SURE_LINE_COMMENT}`;
// Any other bracketed text is kept whole, so a `--` or `/*` inside a name opens no comment.
const BRACKETED_TEXT = String.raw`\[[^\][\n\r'"\x60]*\]`;

// Dialects disagree on backslashes and line comments, so the text is read each way. A comment one of
// them does not see can hold a `/*` or a quote that swallows the write after it.
const READINGS = [PLAIN_QUOTES, ESCAPED_QUOTES].flatMap((quotes) =>
  [SURE_LINE_COMMENT, ANY_LINE_COMMENT, SQL_LINE_COMMENT, CYPHER_LINE_COMMENT].map(
    (comment) =>
      new RegExp(
        [quotes, BACKTICKED, BLOCK_COMMENT, comment, BRACKETED_NAME, BRACKETED_TEXT].join("|"),
        "g",
      ),
  ),
);

// An apostrophe may open no string for the database, so quoted text that holds a write word and
// anything else is kept and judged.
const mayHideWrite = (match: string): boolean => {
  if (!/^['"`]/.test(match)) return false;
  const inner = match.slice(1, -1);
  const word = WRITE_WORD.exec(inner)?.[0];
  return word !== undefined && word !== inner;
};

const blank = (match: string, ...captured: ReadonlyArray<unknown>): string =>
  // The last two arguments of a replacer are the offset and the whole text.
  captured.slice(0, -2).some(Boolean) && !mayHideWrite(match) ? " " : match;

const isWritingStatement = (text: string): boolean =>
  MUTATING_STATEMENT.test(text) ||
  GRAPHQL_MUTATION.test(text) ||
  READINGS.some((reading) => {
    const bare = text.replace(reading, blank);
    return OPENS_STATEMENT.test(bare) && WRITE_WORD.test(bare);
  });

const METHOD_KEYS = new Set(["method", "httpmethod", "requestmethod"]);
const BODY_KEYS = new Set(["body", "data", "payload"]);

const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === "" ||
  (typeof value === "object" && Object.keys(value).length === 0);

const isWritingField = (key: string, value: unknown, fetches: boolean): boolean => {
  const name = key.toLowerCase().replace(/[_-]/g, "");
  // Only a fetch sends a body; a query tool takes its query under `data`.
  if (fetches && BODY_KEYS.has(name)) return !isEmpty(value);
  if (!METHOD_KEYS.has(name) || isEmpty(value)) return false;
  return typeof value !== "string" || !/^(?:get|head)$/i.test(value.trim());
};

const someEntry = (
  value: unknown,
  matches: (key: string, value: unknown) => boolean,
  key = "",
): boolean =>
  matches(key, value) ||
  (typeof value === "object" &&
    value !== null &&
    Object.entries(value).some(([name, entry]) => someEntry(entry, matches, name)));

/** True when the arguments of a tool named with these words ask it to change something. */
export function argumentsAskForWrite(
  nameWords: ReadonlyArray<string>,
  toolArguments: unknown,
): boolean {
  const fetches = nameWords.includes("fetch");
  if (!fetches && !nameWords.includes("query")) return false;
  return someEntry(
    toolArguments,
    (key, value) =>
      (typeof value === "string" && isWritingStatement(value)) ||
      isWritingField(key, value, fetches),
  );
}
