// The sequence every build shares: each layer is built, checked, reviewed and opened as a pull
// request on the one below, and the next starts only then.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { pullRequests } from "../forgeApi.ts";
import { stop } from "../workflow.ts";
import { agent, type AgentThread, ask } from "../workflowAgent.ts";
import { builderOf, inFrameworkOrder, isFrontend, type LayerKind } from "./layers.ts";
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

const CHECKS_WITHIN = "6 hours";

const Built = Schema.Struct({
  branch: Schema.NonEmptyString,
  headSha: HeadSha,
  summary: Schema.String.annotate({ description: "In Brazilian Portuguese: a person reads it." }),
  previewUrl: Schema.optional(WebAddress),
});
type Built = typeof Built.Type;
const Checked = Schema.Struct({ command: Schema.String, exitCode: Schema.Int, headSha: HeadSha });
const Designed = Schema.Struct({ applies: Schema.Boolean, design: Schema.String });
const OpenedByAgent = Schema.Struct({
  headSha: HeadSha,
  pullRequest: Schema.NullOr(Schema.Struct({ number: Schema.Int, url: WebAddress })),
  reason: Schema.String,
});
const Landed = Schema.Struct({
  merged: Schema.Boolean,
  headSha: HeadSha,
  reason: Schema.String,
});

export const OpenedLayer = Schema.Struct({
  layer: Schema.String,
  number: Schema.Int,
  url: WebAddress,
  headSha: HeadSha,
});
type OpenedLayer = typeof OpenedLayer.Type;

export interface Delivery {
  readonly project: string;
  readonly base: string;
  readonly worktreePath: string;
  /** The project's words and the behaviour to reach, for every builder. */
  readonly context: string;
}

export interface Layer {
  readonly layer: LayerKind;
  readonly issue: string;
  readonly scope?: string;
}

interface PlacedLayer extends Layer {
  readonly id: string;
  /** The branch it stacks on. */
  readonly below: string;
  readonly isTop: boolean;
}

const inWorktree = (delivery: Delivery) =>
  ({
    project: delivery.project,
    workspace: { type: "existing_worktree", worktreePath: delivery.worktreePath },
  }) as const;

const designPersistence = (delivery: Delivery, layer: PlacedLayer) =>
  agent(`${layer.id}/persistence`, {
    ...inWorktree(delivery),
    returns: Designed,
    brief: `Act as \`ahrena-engineering-database:chronos\`. Design the persistence of the ${layer.layer} layer of ${layer.issue}, before it is built, with the \`ahrena-engineering-database:designing-persistence\` skill. If it lands in no transactional store, return \`applies\` false. Write no code: return the design.\n\n${delivery.context}\n\n${RULES}`,
  });

const build = (delivery: Delivery, layer: PlacedLayer, design: string) =>
  agent(`${layer.id}/build`, {
    ...inWorktree(delivery),
    returns: Built,
    brief: `Act as \`${builderOf(layer.layer)}\`. Build the ${layer.layer} layer of ${layer.issue}, test-first, on a new \`type/N-slug\` branch cut from \`${layer.below}\`, and commit it. The run checks and reviews it afterwards, so skip your own review loop and pull request.${layer.scope === undefined ? "" : `\n\nScope: ${layer.scope}`}${layer.layer === "wireframe" ? "\n\nWrite the end-to-end skeleton red against the wireframe, and return where a person can see the wireframe as `previewUrl` when it has an address. The run asks for the approval." : ""}${design}\n\n${delivery.context}\n\n${RULES}`,
  });

const fix = (layer: PlacedLayer, round: number, thread: AgentThread, wrong: string) =>
  agent(`${layer.id}/fix/${round}`, {
    thread,
    returns: Built,
    brief: `Round ${round} of ${MAX_ROUNDS} did not approve the layer. Correct what follows on the same branch, commit, and return where the branch is now.\n\n${wrong}\n\n${RULES}`,
  });

type Inspection =
  | { readonly outcome: "approved" }
  | { readonly outcome: "refused"; readonly wrong: string }
  | { readonly outcome: "asked"; readonly findings: Parameters<typeof listed>[0] };

/** Check, then review, one commit. Only a pass of both on that very commit approves it. */
const inspect = Effect.fnUntraced(function* (
  delivery: Delivery,
  layer: PlacedLayer,
  round: number,
  built: Built,
  answers: ReadonlyArray<string>,
) {
  const red =
    isFrontend(layer.layer) && !layer.isTop
      ? " The end-to-end skeleton stays red until the top layer: leave only that out."
      : "";
  const check = yield* agent(`${layer.id}/check/${round}`, {
    ...inWorktree(delivery),
    returns: Checked,
    brief: `Run the repository's own local gate, the command its AGENTS.md or contributing guide names, on \`${built.branch}\` at ${built.headSha}.${red} Change nothing. Return the command, its exit code and the head it ran on; a gate that cannot run is a non-zero exit code.\n\n${RULES}`,
  });
  const { command, exitCode, headSha } = check.value;
  if (headSha !== built.headSha) {
    return {
      outcome: "refused",
      wrong: `The check ran on ${headSha}, and you reported ${built.headSha}. Settle the branch on one commit.`,
    } satisfies Inspection;
  }
  if (exitCode !== 0) {
    return {
      outcome: "refused",
      wrong: `The local check failed: \`${command}\` exited with ${exitCode}.`,
    } satisfies Inspection;
  }
  const { verdict, findings } = yield* review(`${layer.id}/review/${round}`, {
    project: delivery.project,
    worktreePath: delivery.worktreePath,
    base: layer.below,
    headSha: built.headSha,
    answers,
  });
  if (verdict === "approve") return { outcome: "approved" } satisfies Inspection;
  if (verdict === "comment") return { outcome: "asked", findings } satisfies Inspection;
  return {
    outcome: "refused",
    wrong:
      verdict === "stale"
        ? `The branch moved away from ${built.headSha} during the review. Settle it on one commit.`
        : listed(findings),
  } satisfies Inspection;
});

/** Build, then check and review until one commit passes both, for at most `MAX_ROUNDS`. */
const develop = Effect.fnUntraced(function* (delivery: Delivery, layer: PlacedLayer) {
  const designed =
    layer.layer === "oltp" || layer.layer === "schema"
      ? (yield* designPersistence(delivery, layer)).value
      : undefined;
  const { value, thread } = yield* build(
    delivery,
    layer,
    designed?.applies === true
      ? `\n\nBuild it to this persistence design:\n${designed.design}`
      : "",
  );
  let built = value;
  const answers: Array<string> = [];
  for (let round = 1; ; round++) {
    const inspected = yield* inspect(delivery, layer, round, built, answers);
    if (inspected.outcome === "approved") return built;
    const wrong = inspected.outcome === "asked" ? listed(inspected.findings) : inspected.wrong;
    if (round === MAX_ROUNDS) {
      return yield* escalate(`${layer.id}/escalation`, `Camada ${layer.layer}`, wrong);
    }
    if (inspected.outcome === "asked") {
      answers.push(
        yield* askReviewQuestion(
          `${layer.id}/question/${round}`,
          `Camada ${layer.layer}`,
          inspected.findings,
        ),
      );
    }
    const answer = inspected.outcome === "asked" ? `\n\nA person answered: ${answers.at(-1)}` : "";
    built = (yield* fix(layer, round, thread, `${wrong}${answer}`)).value;
  }
});

const approveWireframe = Effect.fnUntraced(function* (layer: PlacedLayer, built: Built) {
  const answer = yield* ask(`${layer.id}/approval`, {
    kind: "wireframe",
    title: `Aprovar o wireframe? ${built.summary}\nBranch ${built.branch}, commit ${built.headSha}`,
    choices: ["Aprovar", { value: "Rejeitar", requireReason: true }],
    links: [
      { label: "Issue", url: layer.issue },
      ...(built.previewUrl === undefined ? [] : [{ label: "Wireframe", url: built.previewUrl }]),
    ],
    timeout: ANSWER_WITHIN,
  });
  if (Option.isNone(answer)) return yield* stop("Wireframe sem aprovação");
  if (answer.value.choice === "Rejeitar") {
    return yield* stop(`Wireframe rejeitado: ${answer.value.reason ?? ""}`);
  }
});

const openPullRequest = Effect.fnUntraced(function* (
  delivery: Delivery,
  layer: PlacedLayer,
  built: Built,
) {
  const { value } = yield* agent(`${layer.id}/pull-request`, {
    ...inWorktree(delivery),
    returns: OpenedByAgent,
    brief: `Open the pull request of \`${built.branch}\` onto \`${layer.below}\`, closing ${layer.issue}, with the \`ahrena-contributing:stacking-pull-requests\` skill and the repository's conventions. Only commit ${built.headSha} passed the local check and the review. If the branch is at any other commit, push and open nothing: return \`pullRequest\` null with the reason. Return the head the pull request has on the forge.\n\n${RULES}`,
  });
  if (value.pullRequest === null || value.headSha !== built.headSha) {
    return yield* stop(
      `Camada ${layer.layer}: o PR não corresponde ao commit aprovado ${built.headSha}. ${value.reason}`,
    );
  }
  return { layer: layer.layer, ...value.pullRequest, headSha: value.headSha } satisfies OpenedLayer;
});

/** Frontend code with no wireframe under it waits on a person saying that no screen changes. */
export const confirmNoScreenChanges = Effect.fnUntraced(function* (layers: ReadonlyArray<Layer>) {
  const kinds = layers.map((layer) => layer.layer);
  if (!kinds.some(isFrontend) || kinds.includes("wireframe")) return;
  const answer = yield* ask("no-wireframe", {
    kind: "wireframe",
    title: "Este frontend não tem wireframe. Nenhuma tela muda para quem usa?",
    choices: ["Nenhuma tela muda", "Parar"],
    timeout: ANSWER_WITHIN,
  });
  if (Option.isNone(answer) || answer.value.choice === "Parar") {
    return yield* stop("Falta o wireframe aprovado");
  }
});

/** Every layer as a stack of pull requests, lowest first, each on an approved commit. */
export const buildStack = Effect.fnUntraced(function* (
  delivery: Delivery,
  layers: ReadonlyArray<Layer>,
) {
  const ordered = inFrameworkOrder(layers);
  const opened: Array<OpenedLayer> = [];
  let below = delivery.base;
  for (const [at, layer] of ordered.entries()) {
    const placed: PlacedLayer = {
      ...layer,
      id: `${at + 1}-${layer.layer}`,
      below,
      isTop: at === ordered.length - 1,
    };
    const built = yield* develop(delivery, placed);
    if (layer.layer === "wireframe") yield* approveWireframe(placed, built);
    opened.push(yield* openPullRequest(delivery, placed, built));
    below = built.branch;
  }
  return opened;
});

/** Merge the stack from the bottom up, once a person has approved it by commit. */
export const landStack = Effect.fnUntraced(function* (
  delivery: Delivery,
  stack: ReadonlyArray<OpenedLayer>,
) {
  const answer = yield* ask("merge-approval", {
    kind: "merge",
    title: `Mergear nesta ordem?\n${stack.map((layer) => `#${layer.number} (${layer.layer}) em ${layer.headSha}`).join("\n")}`,
    choices: ["Aprovar", "Não mergear"],
    links: stack.map((layer) => ({ label: `PR #${layer.number}`, url: layer.url })),
    timeout: ANSWER_WITHIN,
  });
  if (Option.isNone(answer) || answer.value.choice !== "Aprovar") {
    return yield* stop("Merge não aprovado: os PRs continuam abertos");
  }
  for (const [at, layer] of stack.entries()) {
    const standing = yield* pullRequests.wait(
      `checks/${at + 1}`,
      { project: delivery.project, url: layer.url },
      { until: "checks", timeout: CHECKS_WITHIN },
    );
    const green =
      Option.isSome(standing) &&
      standing.value.state === "open" &&
      (standing.value.checks === "passing" || standing.value.checks === "none");
    if (!green) return yield* stop(`PR #${layer.number}: os checks não passaram`);
    const { value } = yield* agent(`land/${at + 1}`, {
      ...inWorktree(delivery),
      returns: Landed,
      brief: `A person approved merging ${layer.url} at ${layer.headSha}. Its lower layers are merged. If its base is not \`${delivery.base}\`, retarget it there first. Merge it the way the repository merges, pinned to that commit (\`gh pr merge --match-head-commit ${layer.headSha}\`). If its head is any other commit, a check is not green, or it conflicts, merge nothing: do not rebase, update or push; return \`merged\` false with the reason in Brazilian Portuguese. Delete no branch.\n\n${RULES}`,
    });
    if (!value.merged || value.headSha !== layer.headSha) {
      return yield* stop(`PR #${layer.number} não foi mergeado: ${value.reason}`);
    }
  }
});
