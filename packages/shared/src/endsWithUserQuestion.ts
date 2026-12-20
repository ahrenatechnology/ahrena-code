// Markdown and punctuation that may follow the question mark: emphasis (`*`, `_`, `~`), closing
// quotes and closing brackets. A backtick is not here, so a reply that ends in a code span or a
// code block never asks.
const TRAILING_MARKUP = new Set([
  "*",
  "_",
  "~",
  '"',
  "'",
  "\u201d",
  "\u2019",
  "\u00bb",
  "\u300d",
  "\u300f",
  ")",
  "]",
]);

/**
 * Whether an assistant reply ends by asking the user a question. Deterministic: after trimming
 * whitespace and trailing markdown (emphasis, closing quotes and brackets), the last character is
 * `?` or `？`. A reply that ends in a code block or code span never asks, whatever it contains.
 */
export function endsWithUserQuestion(text: string): boolean {
  const trimmed = text.trimEnd();
  let end = trimmed.length;
  // A scan from the end, so a long reply with runs of markup in it costs only its tail.
  while (end > 0 && TRAILING_MARKUP.has(trimmed.charAt(end - 1))) end -= 1;
  const last = trimmed.slice(0, end).trimEnd().slice(-1);
  return last === "?" || last === "\uff1f";
}
