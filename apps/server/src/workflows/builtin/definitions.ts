// The development flows that ship with the server. Each fixes in code the order and the gates the
// framework gives as prose, so an agent starts a run instead of choosing the next step.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { stop, subject, title, workflow, type WorkflowDefinition } from "../workflow.ts";
import { agent, ask } from "../workflowAgent.ts";
import {
  buildStack,
  confirmNoScreenChanges,
  type Delivery,
  type Layer,
  landStack,
  OpenedLayer,
} from "./delivery.ts";
import {
  BACKEND,
  DATA,
  FRONTEND,
  inFrameworkOrder,
  LAYER_KINDS,
  type LayerKind,
} from "./layers.ts";
import {
  ANSWER_WITHIN,
  askReviewQuestion,
  escalate,
  HeadSha,
  listed,
  MAX_ROUNDS,
  review,
  RULES,
  WebAddress,
} from "./review.ts";

const REVIEW_ASKS = { question: "Pergunta da revisão", escalation: "Revisão sem aprovação" };
const target = {
  project: Schema.NonEmptyString,
  /** The branch the work starts from. `main` by default. */
  base: Schema.optional(Schema.NonEmptyString),
};
const PullRequests = Schema.Struct({ pullRequests: Schema.Array(OpenedLayer) });

const newWorktree = (base: string) =>
  ({ type: "worktree", baseRef: base, startFromOrigin: true }) as const;
const issueName = (url: string) => {
  const number = /\/(\d+)$/.exec(url)?.[1];
  return number === undefined ? url : `#${number}`;
};

const Scope = Schema.Struct({ worktreePath: Schema.NonEmptyString, context: Schema.String });

const buildFlow = <const Kinds extends ReadonlyArray<LayerKind>>(
  name: string,
  label: string,
  kinds: Kinds,
  lead: string,
) =>
  workflow(
    name,
    {
      version: 1,
      payload: Schema.Struct({
        ...target,
        layers: Schema.Array(
          Schema.Struct({ layer: Schema.Literals(kinds), issue: WebAddress }),
        ).check(
          Schema.isMinLength(1),
          Schema.makeFilter(
            (layers) =>
              new Set(layers.map((layer) => layer.layer)).size === layers.length ||
              "each layer is built once",
          ),
        ),
      }),
      returns: PullRequests,
      asks: { ...REVIEW_ASKS, wireframe: "Wireframe" },
    },
    Effect.fnUntraced(function* (payload) {
      const base = payload.base ?? "main";
      const layers: ReadonlyArray<Layer> = inFrameworkOrder(payload.layers);
      yield* title(`${label}: ${layers.map((layer) => issueName(layer.issue)).join(", ")}`);
      yield* confirmNoScreenChanges(layers);
      const scope = yield* agent("scope", {
        project: payload.project,
        workspace: newWorktree(base),
        returns: Scope,
        brief: `Prepare a build of these layers, in this order:\n${layers.map((layer) => `- ${layer.layer}: ${layer.issue}`).join("\n")}\n\nRead the component map and the code graph with \`ahrena-engineering-fundamentals:reading-the-component-map\` and \`ahrena-engineering-fundamentals:querying-the-code-graph\`. Then ${lead} Write no file. Return the absolute path of the worktree you are in, and as \`context\` what each builder needs: that text, the project's words, folders and test tools, and why each layer not listed is skipped.\n\n${RULES}`,
      });
      const delivery = { project: payload.project, base, ...scope.value };
      return { pullRequests: yield* buildStack(delivery, layers) };
    }),
  );

const Issue = Schema.Struct({ url: WebAddress, title: Schema.String });
const Kind = Schema.Literals(LAYER_KINDS);
const PlannedLayer = Schema.Struct({
  title: Schema.String.annotate({ description: "In Brazilian Portuguese: a person approves it." }),
  scope: Schema.String,
  layer: Schema.NullOr(Kind).annotate({
    description: "Null when the route table does not decide it.",
  }),
  candidates: Schema.Array(Kind).annotate({
    description: "For an undecided layer, what it could be. Otherwise empty.",
  }),
  recommendation: Schema.String,
});
const Plan = Schema.Struct({
  ...Scope.fields,
  layers: Schema.Array(PlannedLayer).check(Schema.isMinLength(1)),
});

/** What the plan says a layer is, or what a person says when the plan could not. */
const routeLayer = Effect.fnUntraced(function* (at: number, planned: typeof PlannedLayer.Type) {
  if (planned.layer !== null) return planned.layer;
  const candidates = planned.candidates.length === 0 ? LAYER_KINDS : planned.candidates;
  const answer = yield* ask(`route/${at}`, {
    kind: "route",
    title: `Quem constrói "${planned.title}"? Recomendação: ${planned.recommendation || "nenhuma"}`,
    choices: [...new Set(candidates), "Parar" as const],
    timeout: ANSWER_WITHIN,
  });
  if (Option.isNone(answer) || answer.value.choice === "Parar") {
    return yield* stop(`Camada "${planned.title}" sem responsável`);
  }
  return answer.value.choice;
});

const deliverIssue = workflow(
  "deliver-issue",
  {
    version: 1,
    payload: Schema.Struct({
      ...target,
      /** The issue's address, or the work in words when no issue owns it yet. */
      request: Schema.NonEmptyString,
    }),
    returns: PullRequests,
    asks: {
      ...REVIEW_ASKS,
      plan: "Plano",
      route: "Responsável pela camada",
      wireframe: "Wireframe",
      merge: "Merge",
    },
  },
  Effect.fnUntraced(function* ({ project, request, ...payload }) {
    const base = payload.base ?? "main";
    const issue = (yield* agent("issue", {
      project,
      returns: Issue,
      brief: `Find the issue that owns this work, or open it, with the \`ahrena-contributing:opening-issues\` skill. When the request already is an issue's address, only read it.\n\nRequest: ${request}\n\n${RULES}`,
    })).value;
    yield* subject(issue.url);
    yield* title(`Entregar ${issueName(issue.url)}: ${issue.title}`);
    const plan = (yield* agent("plan", {
      project,
      workspace: newWorktree(base),
      returns: Plan,
      brief: `Plan ${issue.url} into layers, lowest first, as steps 3 to 5 of \`ahrena-engineering-development:orchestrating-development\` say: read the component map, split the work so each layer is one pull request of one owner, order the layers by what depends on what, and route each with the \`ahrena-engineering-development:routing-concern\` skill. Leave a route the table does not decide undecided, with its candidates and your recommendation. Create nothing and write no file: a person confirms the plan first. Return the absolute path of the worktree you are in, and as \`context\` the behaviour to reach and the project's words, folders and test tools.\n\n${RULES}`,
    })).value;
    const routed: Array<Omit<Layer, "issue"> & { title: string; scope: string }> = [];
    for (const [at, planned] of plan.layers.entries()) {
      const layer = yield* routeLayer(at + 1, planned);
      routed.push({ title: planned.title, scope: planned.scope, layer });
    }
    const layers = inFrameworkOrder(routed);
    const issues =
      layers.length === 1 ? [issue.url] : yield* confirmPlan(project, plan, issue.url, layers);
    const stack = layers.map((layer, at) => ({ ...layer, issue: issues[at] ?? issue.url }));
    yield* confirmNoScreenChanges(stack);
    const delivery = {
      project,
      base,
      worktreePath: plan.worktreePath,
      context: plan.context,
    } satisfies Delivery;
    const opened = yield* buildStack(delivery, stack);
    yield* landStack(delivery, opened);
    return { pullRequests: opened };
  }),
);

/** Ask a person for the plan, and only then make one issue per layer, in the plan's order. */
const confirmPlan = Effect.fnUntraced(function* (
  project: string,
  plan: Pick<typeof Plan.Type, "worktreePath">,
  issue: string,
  layers: ReadonlyArray<{ readonly title: string; readonly layer: LayerKind; scope: string }>,
) {
  const lines = layers.map((layer, at) => `${at + 1}. ${layer.title} (${layer.layer})`).join("\n");
  const answer = yield* ask("plan-approval", {
    kind: "plan",
    title: `Aprovar este plano?\n${lines}`,
    choices: ["Aprovar", { value: "Rejeitar", requireReason: true }],
    links: [{ label: "Issue", url: issue }],
    timeout: ANSWER_WITHIN,
  });
  if (Option.isNone(answer) || answer.value.choice !== "Aprovar") {
    return yield* stop("Plano não aprovado");
  }
  const created = yield* agent("issues", {
    project,
    workspace: { type: "existing_worktree", worktreePath: plan.worktreePath },
    returns: Schema.Struct({
      issues: Schema.Array(WebAddress).check(
        Schema.isMinLength(layers.length),
        Schema.isMaxLength(layers.length),
      ),
    }),
    brief: `A person approved this plan for ${issue}. Make one sub-issue per layer with steps 4 to 6 of the \`ahrena-contributing:planning-changes\` skill, reusing any that already exist, and return their addresses in this order:\n${layers.map((layer, at) => `${at + 1}. ${layer.title} (${layer.layer}): ${layer.scope}`).join("\n")}\n\n${RULES}`,
  });
  return created.value.issues;
});

const Change = Schema.Struct({
  worktreePath: Schema.NonEmptyString,
  baseSha: HeadSha,
  headSha: HeadSha,
  writable: Schema.Boolean.annotate({
    description: "Whether the head branch is in the base repository, so a fix can be pushed.",
  }),
});
const Published = Schema.Struct({ headSha: HeadSha });
const Fixed = Schema.Struct({ headSha: HeadSha, pushed: Schema.Boolean });
const ReviewResult = Schema.Struct({
  verdict: Schema.Literals(["approve", "request-changes"]),
  headSha: HeadSha,
  rounds: Schema.Int,
});

const reviewChange = workflow(
  "review-change",
  {
    version: 1,
    payload: Schema.Struct({ ...target, pullRequest: WebAddress }),
    returns: ReviewResult,
    asks: REVIEW_ASKS,
  },
  Effect.fnUntraced(function* ({ project, pullRequest, ...payload }) {
    const what = `PR ${issueName(pullRequest)}`;
    yield* subject(pullRequest);
    yield* title(`Revisar ${what}`);
    const readHead = `Fetch ${pullRequest}, check its head out detached in the worktree you are in, and return that worktree's absolute path, the merge base with the pull request's base branch, and the head. Review nothing.\n\n${RULES}`;
    const first = yield* agent("change/1", {
      project,
      workspace: newWorktree(payload.base ?? "main"),
      returns: Change,
      brief: readHead,
    });
    let change = first.value;
    const answers: Array<string> = [];
    for (let round = 1; ; round++) {
      const inWorktree = {
        project,
        workspace: { type: "existing_worktree", worktreePath: change.worktreePath },
      } as const;
      const { headSha } = change;
      let { verdict, findings } = yield* review(`review/${round}`, {
        project,
        worktreePath: change.worktreePath,
        base: change.baseSha,
        headSha,
        answers,
      });
      if (verdict !== "stale") {
        const published = yield* agent(`publish/${round}`, {
          ...inWorktree,
          returns: Published,
          brief: `Publish a review of ${pullRequest} at ${headSha} with the \`ahrena-engineering-quality:publishing-review-verdicts\` skill. The verdict is decided: ${verdict}. Publish it as it is, with these findings, and only if the pull request is still at that commit; do not land it. Return the pull request's head.\n\n${listed(findings) || "No findings."}\n\n${RULES}`,
        });
        if (published.value.headSha !== headSha) verdict = "stale";
      }
      if (verdict === "approve") return { verdict, headSha, rounds: round };
      if (verdict === "request-changes" && !change.writable) {
        return { verdict, headSha, rounds: round };
      }
      if (round === MAX_ROUNDS) return yield* escalate("escalation", what, listed(findings));
      if (verdict === "comment") {
        answers.push(yield* askReviewQuestion(`question/${round}`, what, findings));
      }
      if (verdict === "request-changes") {
        const fixed = yield* agent(`fix/${round}`, {
          ...inWorktree,
          returns: Fixed,
          brief: `Act as \`ahrena-engineering-quality:erodos\`. Apply these findings to ${pullRequest}, reviewed at ${headSha}, with the \`ahrena-engineering-quality:applying-fixes\` skill, and push one commit to its head branch. Return the head, and whether you pushed.\n\n${listed(findings)}\n\n${RULES}`,
        });
        if (!fixed.value.pushed) return yield* escalate("escalation", what, listed(findings));
      }
      change = (yield* agent(`change/${round + 1}`, {
        thread: first.thread,
        returns: Change,
        brief: readHead,
      })).value;
    }
  }),
);

export const builtInWorkflows: ReadonlyArray<WorkflowDefinition> = [
  buildFlow(
    "build-frontend",
    "Construir frontend",
    FRONTEND,
    "write the behaviour scenario the feature must exhibit, in the project's scenario style.",
  ),
  buildFlow(
    "build-backend",
    "Construir backend",
    BACKEND,
    "write the behaviour scenario the capability must exhibit, in the project's scenario style.",
  ),
  buildFlow(
    "build-data",
    "Construir dados",
    DATA,
    "write the data contract the capability must satisfy: schema, types, keys, freshness and pinned source.",
  ),
  deliverIssue,
  reviewChange,
];
