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
  inStackOrder,
  landStack,
  OpenedLayer,
  type Unit,
} from "./delivery.ts";
import { buildGraph, developIssueGraph, reviewChangeGraph } from "./graphs.ts";
import {
  BACKEND,
  builderOf,
  checkPlannedUnit,
  DATA,
  FRONTEND,
  LAYER_KINDS,
  type LayerKind,
} from "./layers.ts";
import {
  ANSWER_WITHIN,
  askReviewQuestion,
  escalate,
  escalateRefusal,
  HeadSha,
  listed,
  publishVerdict,
  Repository,
  review,
  reviewAttempts,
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
) => ({
  graph: buildGraph(name, kinds),
  label,
  ...workflow(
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
      const units = inStackOrder(
        payload.layers.map(({ layer, issue }) => ({ layers: [layer], issue })),
      );
      yield* title(`${label}: ${units.map((unit) => issueName(unit.issue)).join(", ")}`);
      yield* confirmNoScreenChanges(units);
      const scope = yield* agent("scope", {
        project: payload.project,
        workspace: newWorktree(base),
        returns: Scope,
        brief: `Prepare a build of these layers, in this order:\n${units.map((unit) => `- ${unit.layer}: ${unit.issue}`).join("\n")}\n\nRead the component map and the code graph with \`ahrena-engineering-fundamentals:reading-the-component-map\` and \`ahrena-engineering-fundamentals:querying-the-code-graph\`. Then ${lead} Write no file. Return the absolute path of the worktree you are in, and as \`context\` what each builder needs: that text, the project's words, folders and test tools, and why each layer not listed is skipped.\n\n${RULES}`,
      });
      const delivery = { project: payload.project, base, ...scope.value };
      const opened = yield* buildStack(delivery, units);
      return { pullRequests: opened.map((layer) => layer.opened) };
    }),
  ),
});

const Issue = Schema.Struct({ url: WebAddress, title: Schema.String });
const Kind = Schema.Literals(LAYER_KINDS);
const PlannedUnit = Schema.Struct({
  title: Schema.String.annotate({ description: "In Brazilian Portuguese: a person approves it." }),
  scope: Schema.String,
  layers: Schema.Array(Kind).annotate({
    description: "The layers of one clade it builds. Empty when the route table does not decide.",
  }),
  candidates: Schema.Array(Kind).annotate({
    description: "For an undecided unit, the layer it could be. Otherwise empty.",
  }),
  recommendation: Schema.String,
  verification: Schema.String.annotate({ description: "How to tell the unit is done." }),
  files: Schema.Array(Schema.String).annotate({ description: "The paths it expects to touch." }),
});
const Plan = Schema.Struct({
  ...Scope.fields,
  units: Schema.Array(PlannedUnit).check(Schema.isMinLength(1)),
});

/** What the plan says a unit's layers are, or what a person says when the plan could not. */
const routeUnit = Effect.fnUntraced(function* (at: number, planned: typeof PlannedUnit.Type) {
  if (planned.layers.length > 0) return planned.layers;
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
  return [answer.value.choice];
});

/** Stop the run on a unit no one builder can take, or that cannot be told done. */
const checkUnit = Effect.fnUntraced(function* (unit: Unit & { readonly title: string }) {
  const check = checkPlannedUnit({
    layers: unit.layers,
    verification: unit.verification ?? "",
  });
  if (!check.accepted) return yield* stop(`Unidade "${unit.title}": ${check.reason}`);
  // Only the wireframe has its own builder inside a clade, and its own approval.
  if (new Set(unit.layers.map(builderOf)).size > 1) {
    return yield* stop(`Unidade "${unit.title}": o wireframe é uma unidade própria.`);
  }
});

const developIssue = workflow(
  "develop-issue",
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
    yield* title(`Desenvolver ${issueName(issue.url)}: ${issue.title}`);
    const plan = (yield* agent("plan", {
      project,
      workspace: newWorktree(base),
      returns: Plan,
      brief: `Plan ${issue.url} into units, lowest first, as steps 3 to 5 of \`ahrena-engineering-development:orchestrating-development\` say: read the component map, and split the work so each unit is one pull request of one owner. A unit's layers belong to one clade (frontend, backend, database for \`oltp\`, data), and a wireframe is a unit of its own. Order the units by what depends on what, and route each with the \`ahrena-engineering-development:routing-concern\` skill. Leave a route the table does not decide without layers, with its candidates and your recommendation. Give each unit how to verify it is done and the paths it expects to touch. Create nothing and write no file: a person confirms the plan first. Return the absolute path of the worktree you are in, and as \`context\` the behaviour to reach and the project's words, folders and test tools.\n\n${RULES}`,
    })).value;
    const routed: Array<Omit<Unit, "issue"> & { title: string; scope: string }> = [];
    for (const [at, planned] of plan.units.entries()) {
      const { title, scope, verification, files } = planned;
      const layers = yield* routeUnit(at + 1, planned);
      routed.push({ title, scope, verification, files, layers });
    }
    for (const unit of routed) yield* checkUnit({ ...unit, issue: issue.url });
    const units = inStackOrder(routed.map((unit) => ({ ...unit, issue: issue.url })));
    const issues =
      units.length === 1 ? [issue.url] : yield* confirmPlan(project, plan, issue.url, units);
    const stack = units.map((unit, at) => ({ ...unit, issue: issues[at] ?? issue.url }));
    yield* confirmNoScreenChanges(stack);
    const delivery = {
      project,
      base,
      worktreePath: plan.worktreePath,
      context: plan.context,
    } satisfies Delivery;
    const opened = yield* buildStack(delivery, stack);
    yield* landStack(delivery, opened);
    return { pullRequests: opened.map((layer) => layer.opened) };
  }),
);

/** Ask a person for the plan, and only then make one issue per unit, in the plan's order. */
const confirmPlan = Effect.fnUntraced(function* (
  project: string,
  plan: Pick<typeof Plan.Type, "worktreePath">,
  issue: string,
  units: ReadonlyArray<{
    readonly title: string;
    readonly scope: string;
    readonly layers: ReadonlyArray<LayerKind>;
  }>,
) {
  const lines = units
    .map((unit, at) => `${at + 1}. ${unit.title} (${unit.layers.join(", ")})`)
    .join("\n");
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
        Schema.isMinLength(units.length),
        Schema.isMaxLength(units.length),
      ),
    }),
    brief: `A person approved this plan for ${issue}. Make one sub-issue per unit with steps 4 to 6 of the \`ahrena-contributing:planning-changes\` skill, reusing any that already exist, and return their addresses in this order:\n${units.map((unit, at) => `${at + 1}. ${unit.title} (${unit.layers.join(", ")}): ${unit.scope}`).join("\n")}\n\n${RULES}`,
  });
  return created.value.issues;
});

const Change = Schema.Struct({
  repository: Repository,
  branch: Schema.NonEmptyString.annotate({ description: "The pull request's head branch." }),
  worktreePath: Schema.NonEmptyString,
  baseSha: HeadSha,
  headSha: HeadSha,
  writable: Schema.Boolean.annotate({
    description: "Whether the head branch is in the base repository, so a fix can be pushed.",
  }),
});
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
    const readHead = `Fetch ${pullRequest}, check its head out detached in the worktree you are in, and return the repository, the name of its head branch, that worktree's absolute path, the merge base with the pull request's base branch, and the head. Review nothing.\n\n${RULES}`;
    const first = yield* agent("change/1", {
      project,
      workspace: newWorktree(payload.base ?? "main"),
      returns: Change,
      brief: readHead,
    });
    let change = first.value;
    const answers: Array<string> = [];
    const attempts = reviewAttempts();
    for (let round = 1; ; round++) {
      const { headSha } = change;
      const reviewed = yield* review(`review/${round}`, {
        repository: change.repository,
        branch: change.branch,
        project,
        worktreePath: change.worktreePath,
        base: change.baseSha,
        headSha,
        executionPermitted: change.writable,
        answers,
      });
      if (reviewed.verdict === "refused") {
        return yield* escalateRefusal("escalation", what, reviewed.findings);
      }
      const { findings } = reviewed;
      let { verdict } = reviewed;
      if (verdict !== "stale") {
        const current = yield* publishVerdict(
          `publish/${round}`,
          { project, worktreePath: change.worktreePath },
          pullRequest,
          headSha,
          verdict,
          findings,
        );
        if (!current) verdict = "stale";
      }
      if (verdict === "approve") return { verdict, headSha, rounds: round };
      if (verdict === "request-changes" && !change.writable) {
        return { verdict, headSha, rounds: round };
      }
      if (attempts.exhausted(headSha, reviewed.verdict === "stale" ? undefined : reviewed.round)) {
        return yield* escalate("escalation", what, listed(findings));
      }
      if (verdict === "comment") {
        answers.push(yield* askReviewQuestion(`question/${round}`, what, findings));
      }
      if (verdict === "request-changes") {
        const fixed = yield* agent(`fix/${round}`, {
          project,
          workspace: { type: "existing_worktree", worktreePath: change.worktreePath },
          agent: "ahrena-engineering-quality:erodos",
          returns: Fixed,
          brief: `Apply these findings to ${pullRequest}, reviewed at ${headSha}, with the \`ahrena-engineering-quality:applying-fixes\` skill, and push one commit to its head branch. Return the head, and whether you pushed.\n\n${listed(findings)}\n\n${RULES}`,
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
  {
    ...developIssue,
    label: "Desenvolver issue",
    aliases: ["deliver-issue"],
    graph: developIssueGraph(LAYER_KINDS),
  },
  { ...reviewChange, label: "Revisar mudança", graph: reviewChangeGraph },
];
