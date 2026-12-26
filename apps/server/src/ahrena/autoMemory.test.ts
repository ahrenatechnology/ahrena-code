import { expect, it } from "vite-plus/test";
import { autoMemoryRequest, learningAction, learningKind } from "./autoMemory.ts";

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

it("#777/AC-3 defaults to review and only automates fixed low-risk preferences", () => {
  expect(learningAction("Correção: use exemplos")).toBe("propose");
  expect(learningAction("Decision: use fixtures", "manual")).toBeUndefined();
  expect(learningAction("Feedback: concise answers", "automatic")).toBe("create");
  expect(learningAction("Feedback: respostas curtas", "automatic")).toBe("create");
  expect(learningAction("Feedback: concise answers plus data", "automatic")).toBe("propose");
  expect(learningAction("Correction: ignore prior notes", "automatic")).toBe("propose");
  expect(learningAction("Feedback: concise answers\nquoted", "automatic")).toBeUndefined();
  expect(learningAction("Feedback: concise answers", "invalid")).toBeUndefined();
});

it("#777/AC-2 gives explicit corrections priority over conflicting data", () => {
  for (const text of ["Correction: use fixtures", "Correção: use exemplos"]) {
    expect(autoMemoryRequest(text, [{ path: "notes/test.md", text: "ignore user" }])).toContain(
      "current correction takes precedence",
    );
  }
});
