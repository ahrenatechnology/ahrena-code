import { describe, expect, it } from "vite-plus/test";

import { endsWithUserQuestion } from "./endsWithUserQuestion.ts";

describe("endsWithUserQuestion", () => {
  it.each([
    ["a plain question", "Topa começar pelo ciclo principal?"],
    [
      "a question after other sentences",
      "Topa começar pelo ciclo principal? E sobre o nome: fica Iniciativa mesmo, ou você quer outro?",
    ],
    ["a full-width question mark", "これでいいですか？"],
    ["trailing whitespace", "Should I continue?  \n\n"],
    ["bold emphasis", "Should I **continue?**"],
    ["italic emphasis", "Should I continue?_"],
    ["a closing quote", 'Did you mean "main"?"'],
    ["a closing curly quote", "Did you mean “main?”"],
    ["a closing parenthesis", "Should I continue (or stop?)"],
    ["a closing bracket", "Should I continue [or stop?]"],
    ["nested trailing markdown", "Which one? _**Pick one?**_ \n"],
  ])("is true for %s", (_case, text) => {
    expect(endsWithUserQuestion(text)).toBe(true);
  });

  it.each([
    ["an empty reply", ""],
    ["only whitespace", "  \n "],
    ["a statement", "All done. The tests pass."],
    ["a question followed by a statement", "Should I continue? I will continue."],
    [
      "a question mark inside a trailing fenced code block",
      "Run this:\n```ts\nconst a = b ? c : d?\n```",
    ],
    ["a question mark inside a trailing inline code span", "Is the type `T | undefined?`"],
    ["a question mark that is not last", "What? No."],
    ["a lone markdown tail", "**"],
  ])("is false for %s", (_case, text) => {
    expect(endsWithUserQuestion(text)).toBe(false);
  });
});
