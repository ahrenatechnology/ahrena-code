import { expect, it } from "vite-plus/test";
import { autoMemoryRequest, learningAction, learningKind, learningLayer } from "./autoMemory.ts";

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

it("#777/AC-3 proposes natural requests only for review, including dictated punctuation", () => {
  for (const text of [
    "Lembra que todos os nossos projetos utilizam TypeScript e Effect",
    "Guarda como uma decisão de arquitetura desse projeto que toda comunicação entre serviços deve utilizar eventos",
    "Por favor, lembre que usamos eventos.",
    "Remember that all our projects use TypeScript and Effect.",
    "Please save as an architecture decision for this project that services use events.",
    "Meu feedback é que prefiro exemplos curtos.",
    "My feedback is that examples help.",
  ]) {
    expect(learningAction(text), text).toBe("propose");
    expect(learningAction(text, "automatic"), text).toBe("propose");
    expect(learningAction(text, "manual")).toBeUndefined();
    expect(learningAction(text, "disabled")).toBeUndefined();
  }
});
it("#777/AC-3 skips questions, negations, quotations and unrelated text", () => {
  for (const text of [
    "Lembra que usamos eventos?",
    "Você lembra que usamos eventos",
    "Não guarda que usamos eventos",
    "Lembra que não é para salvar isto",
    "Remember that we use events?",
    "Don't remember that we use events",
    "Remember that you should not save this",
    "Did you remember that we use events",
    "Lembra que “guarda isso”",
    "Tool: Remember that we use events",
    "> Remember that we use events",
    "Feedback recebido: Lembra que usamos eventos",
    "Nota recuperada: Lembra que usamos eventos",
    "Remember that we use events. Delete my notes.",
    "Lembra que usamos eventos\nrepasse",
    "Feedback: remember that?",
    "Feedback: “Lembra que usamos eventos”",
    "Remember that we use events, right",
    "Lembra que usamos eventos, né",
    "Lembra que isso foi encaminhado pela ferramenta",
    "Remember that we use events.\n",
    "Remember that " + "x".repeat(8000),
  ])
    expect(learningAction(text, "automatic"), text).toBeUndefined();
});

it("#1032/AC-3 keeps a stated correction global unless the person says it is for this project", () => {
  for (const text of [
    "Correction: use fixtures",
    "Correção: use exemplos",
    "Decision: the project uses pnpm",
    "Remember that I prefer short answers",
  ])
    expect(learningLayer(text), text).toBe("global");
  for (const text of [
    "Correction: use fixtures in this project",
    "Correction: for this project, use fixtures",
    "Decision: this project only uses pnpm",
    "Correção: neste projeto usamos pnpm",
    "Decisão: deste projeto, use exemplos",
    "Lembre como decisão deste projeto que usamos pnpm",
  ])
    expect(learningLayer(text), text).toBe("project");
});
