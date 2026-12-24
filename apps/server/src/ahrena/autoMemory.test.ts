import { expect, it } from "vite-plus/test";
import { learningKind } from "./autoMemory.ts";

it("#698/AC-3 requires an explicit single user statement", () => {
  expect(learningKind("Correção: faça assim")).toBe("correction");
  expect(learningKind("Decisão: manter")).toBe("decision");
  expect(learningKind("Feedback: avoid this")).toBe("feedback");
  for (const text of [
    "Decision: ",
    "A decision: try",
    "Feedback: ok\nquoted",
    "Decision: \nquoted",
    "> Decision: quoted",
  ])
    expect(learningKind(text)).toBeUndefined();
});
