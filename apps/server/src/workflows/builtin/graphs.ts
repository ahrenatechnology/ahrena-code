// The graphs of the built-in workflows, declared beside them: their steps sit in helpers across
// these files, behind a factory, which the reader of a definition file cannot follow.
// definitions.test.ts holds each graph to the steps its runs take.
import type { WorkflowGraph } from "@t3tools/contracts";

import type { Part } from "./drawing.ts";
import { drawGraph } from "./drawing.ts";
import { isFrontend, type LayerKind } from "./layers.ts";

const agent = (name: string): Part => ({ kind: "agent", name });
const ask = (name: string): Part => ({ kind: "ask", name });
const when = (condition: string, ...steps: ReadonlyArray<Part>): Part => ({
  when: condition,
  steps,
});
/** A node that ends the run when `condition` holds. */
const stopWhen = (condition: string): Part => when(condition, { kind: "stop", name: condition });

/**
 * The review of one commit: its comparison with the last verdict's, a round of the budget, the
 * route, each lens, and the verdict.
 */
const review = (at: string): ReadonlyArray<Part> => [
  { kind: "step", name: `${at}/compare` },
  when(
    "o código mudou desde o último veredito",
    { kind: "step", name: `${at}/claim` },
    when(
      "há rodada no orçamento e o commit não tem veredito",
      agent(`${at}/route`),
      { repeat: "por lente", parallel: true, steps: [agent(`${at}/lens/{}`)] },
      { kind: "step", name: `${at}/record` },
    ),
  ),
];

const noScreenChanges = when(
  "frontend sem wireframe",
  ask("no-wireframe"),
  stopWhen("Falta o wireframe aprovado"),
);

const escalation = (name: string) =>
  when("sem rodada ou sem tentativa para aprovar", ask(name), {
    kind: "stop",
    name: "Revisão sem aprovação",
  });

const question = (name: string) =>
  when(
    "a revisão ficou com perguntas",
    ask(name),
    stopWhen("A pergunta da revisão ficou sem resposta"),
  );

/** Build one layer, check and review it until a commit passes, and open its pull request. */
const layer = (kinds: ReadonlyArray<LayerKind>): ReadonlyArray<Part> => [
  agent("{}/build"),
  {
    repeat: "até 3 rodadas",
    steps: [
      agent("{}/check/{}"),
      when("o check passou", ...review("{}/review/{}"), { leave: "aprovado" }),
      escalation("{}/escalation"),
      question("{}/question/{}"),
      agent("{}/fix/{}"),
    ],
  },
  ...(kinds.includes("wireframe")
    ? [
        when(
          "camada de wireframe",
          ask("{}/approval"),
          stopWhen("Wireframe rejeitado ou sem aprovação"),
        ),
      ]
    : []),
  agent("{}/pull-request"),
  stopWhen("O PR não corresponde ao commit aprovado"),
  agent("{}/publish"),
  stopWhen("O PR saiu do commit aprovado"),
];

const stack = (kinds: ReadonlyArray<LayerKind>): Part => ({
  repeat: "por camada",
  steps: layer(kinds),
});

/** A layer moved onto the base after the one below it merged is reviewed again. */
const restack: ReadonlyArray<Part> = [
  agent("{}/restack"),
  stopWhen("O restack parou"),
  agent("{}/restack/check/1"),
  when("o check passou", ...review("{}/restack/review/1")),
  escalation("{}/restack/escalation"),
  when("há um veredito", agent("{}/restack/publish")),
  stopWhen("O commit restackeado não foi aprovado"),
];

const land: ReadonlyArray<Part> = [
  {
    repeat: "por PR, de baixo para cima",
    steps: [
      when("não é a camada de baixo", ...restack),
      { kind: "pullRequestWait", name: "checks/{}" },
      { kind: "step", name: "land/{}/ci" },
      stopWhen("Os checks não passaram ou nenhum rodou"),
      agent("land/{}"),
      stopWhen("O PR não foi mergeado"),
    ],
  },
];

export const buildGraph = (name: string, kinds: ReadonlyArray<LayerKind>): WorkflowGraph =>
  drawGraph(name, [
    ...(kinds.some(isFrontend) ? [noScreenChanges] : []),
    agent("scope"),
    stack(kinds),
  ]);

export const developIssueGraph = (kinds: ReadonlyArray<LayerKind>): WorkflowGraph =>
  drawGraph("develop-issue", [
    agent("issue"),
    agent("plan"),
    {
      repeat: "por camada planejada",
      steps: [
        when("a tabela de rotas não decide", ask("route/{}"), stopWhen("Camada sem responsável")),
      ],
    },
    when(
      "mais de uma camada",
      ask("plan-approval"),
      stopWhen("Plano não aprovado"),
      agent("issues"),
    ),
    noScreenChanges,
    stack(kinds),
    ...land,
  ]);

export const reviewChangeGraph = drawGraph("review-change", [
  agent("change/1"),
  {
    repeat: "até 3 rodadas",
    steps: [
      ...review("review/{}"),
      when("o head não mudou", agent("publish/{}")),
      { leave: "aprovado, ou mudanças pedidas num fork sem escrita" },
      escalation("escalation"),
      question("question/{}"),
      when(
        "a revisão pediu mudanças",
        agent("fix/{}"),
        when("a correção não subiu", ask("escalation"), {
          kind: "stop",
          name: "Revisão sem aprovação",
        }),
      ),
      agent("change/{}"),
    ],
  },
]);
