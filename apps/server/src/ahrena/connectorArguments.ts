// The arguments of a connector `query` or `fetch`. Both verbs can also write, so a call named for
// one is a read only when what it is given asks for no change. Judged by shape, failing closed: a
// phrase that opens like a statement is refused. A function with side effects is not seen.

// Where a statement can start: the text's start, a separator, a new line or a closed comment.
const STATEMENT_START = String.raw`(?:^|[;(\n\r]|\*\/)[^\S\n\r]*`;

const MUTATING_STATEMENT = new RegExp(
  STATEMENT_START +
    String.raw`(?:(?:insert|update|delete|merge|upsert|create|drop|alter|truncate|rename|grant|revoke|exec|execute|vacuum|reindex|cluster|refresh|lock|set|reset|attach|detach|pragma)\b|replace\b(?!\s*\()|call\s+[\w."]+\s*\(|copy\s+[\w."]+\s*(?:\(|from\b|to\b)|comment\s+on\b|load\s+(?:data|xml|extension)\b|do\s*(?:\$|'|language\b))`,
  "i",
);
const OPENS_WITH_OR_EXPLAIN = new RegExp(`${STATEMENT_START}(?:with|explain)\\b`, "i");
const DATA_CHANGE = /\b(?:insert|update|delete|merge|upsert|truncate|drop|alter|create)\b/i;
const OPENS_SELECT = new RegExp(`${STATEMENT_START}(?:select|with)\\b`, "i");
const INTO = /\binto\b/i;
const GRAPHQL_MUTATION = /(?:^|[;(){},\n\r]|\*\/)[^\S\n\r]*mutation\b\s*(?:\w+\s*)?[({@]/i;

const isWritingStatement = (text: string): boolean =>
  MUTATING_STATEMENT.test(text) ||
  GRAPHQL_MUTATION.test(text) ||
  (OPENS_WITH_OR_EXPLAIN.test(text) && DATA_CHANGE.test(text)) ||
  (OPENS_SELECT.test(text) && INTO.test(text));

const METHOD_KEYS = new Set(["method", "httpmethod", "requestmethod"]);
const BODY_KEYS = new Set(["body", "data", "payload"]);

const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  value === "" ||
  (typeof value === "object" && Object.keys(value).length === 0);

const isWritingField = (key: string, value: unknown): boolean => {
  const name = key.toLowerCase().replace(/[_-]/g, "");
  if (BODY_KEYS.has(name)) return !isEmpty(value);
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
      (fetches && isWritingField(key, value)),
  );
}
