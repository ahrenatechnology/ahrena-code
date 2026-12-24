// The arguments of a connector `query` or `fetch`, which can also write: a read only when they ask
// for no change. Judged by shape, failing closed. Comments and longer literals are judged as text,
// so a plain read with a write word in one is refused. A string that is wholly one web address is
// not query text. A function with side effects is not seen.

// Where a statement can start: the text's start, a separator, a new line or a closed comment.
const STATEMENT_START = String.raw`(?:^|[;(\n\r]|\*\/)[^\S\n\r]*`;

const MUTATING_STATEMENT = new RegExp(
  STATEMENT_START +
    String.raw`(?:(?:insert|update|delete|merge|upsert|create|drop|alter|truncate|rename|grant|revoke|exec|execute|vacuum|reindex|cluster|refresh|lock|set|reset|attach|detach|pragma)\b|replace\b(?!\s*\()|call\s+(?:[\w."\`]+\s*[(;]|(?=\S*[_."\`])[\w."\`]+\s*$)|bulk\s+insert\b|copy\s+[\w."]+\s*(?:\(|from\b|to\b)|comment\s+on\b|load\s+(?:data|xml|extension)\b|do\s*(?:\$|'|language\b))`,
  "i",
);
// A statement that can go on to write without a separator (`SELECT 1 DELETE FROM a`), and the words
// that do it. An everyday English word opens one only at STATEMENT_START; the others count anywhere,
// so none hides behind a comment. MySQL runs what is inside `/*!`.
const OPENS_STATEMENT = new RegExp(
  String.raw`\b(?:select|explain|declare|unwind|foreach|waitfor|cypher)\b|\/\*M?!|` +
    STATEMENT_START +
    String.raw`(?:analyze|with|from|use|if|match|start|load|call|return|table|values|while|print|optional|profile|begin)\b`,
  "i",
);
const WRITE_WORD =
  /\b(?:(?:insert|update|delete|merge|upsert|truncate|drop|alter|create|into|set|remove|exec|execute|grant|revoke|rename|attach|detach|vacuum|reindex)\b|replace\b(?!\s*\())/i;
const GRAPHQL_MUTATION = /(?:^|[;(){},\n\r]|\*\/)[^\S\n\r]*mutation\b\s*(?:\w+\s*)?[({@]/i;

// A quoted, backticked or bracketed single word names a value or a column. One that touches another
// quote or word is left, as in `''delete''`, where the word is bare.
const QUOTED_WORD = /(?<![\w'"`[])(?:(['"`])\w+\1|\[\w+\])(?![\w'"`\]])/g;

// A quote of a blanked kind left over may be the real partner of a blanked one, which would hide the
// word between them, so then nothing is blanked.
const withoutQuotedWords = (text: string): string => {
  const quotes = new Set<string>();
  const blanked = text.replace(QUOTED_WORD, (quoted) => {
    quotes.add(quoted.charAt(0)).add(quoted.charAt(quoted.length - 1));
    return " ";
  });
  return [...quotes].some((quote) => blanked.includes(quote)) ? text : blanked;
};

const isWritingStatement = (text: string): boolean =>
  MUTATING_STATEMENT.test(text) ||
  GRAPHQL_MUTATION.test(text) ||
  (OPENS_STATEMENT.test(text) && WRITE_WORD.test(withoutQuotedWords(text)));

// Its path can hold words of a statement. Decided by the value, so no argument name excuses one.
const WEB_ADDRESS = /^https?:\/\/\S+$/i;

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
      (typeof value === "string" && !WEB_ADDRESS.test(value) && isWritingStatement(value)) ||
      isWritingField(key, value, fetches),
  );
}
