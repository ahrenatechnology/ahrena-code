// The sequence every build shares: each layer is built, checked, reviewed and opened as a pull
// request on the one below, and the next starts only then.
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { pullRequests } from "../forgeApi.ts";
import { step, stop } from "../workflow.ts";
import { agent, type AgentThread, ask } from "../workflowAgent.ts";
import { PullRequestStanding, standingOf } from "../WorkflowForge.ts";
import {
  buildSkillOf,
  builderOf,
  inFrameworkOrder,
  isFrontend,
  languageSkillsOf,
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

const CHECKS_WITHIN = "6 hours";
/** The status a published verdict sets. It reports the review, so it is no check of the code. */
const VERDICT_STATUS = "argos/verdict";

const Built = Schema.Struct({
  repository: Repository,
  branch: Schema.NonEmptyString,
  headSha: HeadSha,
  summary: Schema.String.annotate({ description: "In Brazilian Portuguese: a person reads it." }),
  previewUrl: Schema.optional(WebAddress),
});
type Built = typeof Built.Type;
const Checked = Schema.Struct({ command: Schema.String, exitCode: Schema.Int, headSha: HeadSha });
const OpenedByAgent = Schema.Struct({
  headSha: HeadSha,
  pullRequest: Schema.NullOr(Schema.Struct({ number: Schema.Int, url: WebAddress })),
  reason: Schema.String,
});
const Restacked = Schema.Struct({
  restacked: Schema.Boolean,
  headSha: HeadSha,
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

/** One pull request of one owner: layers of one clade. */
export interface Unit {
  readonly layers: ReadonlyArray<LayerKind>;
  readonly issue: string;
  readonly scope?: string;
  /** How to tell it is done. */
  readonly verification?: string;
  /** The paths it expects to touch, which call for their languages' writing skills. */
  readonly files?: ReadonlyArray<string>;
}

interface PlacedUnit extends Unit {
  readonly id: string;
  /** Its layers, as a person reads them. */
  readonly name: string;
  /** Its lowest layer, whose builder builds it. */
  readonly layer: LayerKind;
  /** The branch it stacks on. */
  readonly below: string;
  /** Whether the end-to-end skeleton may still fail on this layer. */
  readonly skeletonMayBeRed: boolean;
}

/** An open layer, with what landing it needs beyond what the run returns. */
interface StackedLayer {
  readonly placed: PlacedUnit;
  readonly opened: OpenedLayer;
  readonly repository: string;
  readonly branch: string;
  readonly answers: ReadonlyArray<string>;
}

const inWorktree = (delivery: Delivery) =>
  ({
    project: delivery.project,
    workspace: { type: "existing_worktree", worktreePath: delivery.worktreePath },
  }) as const;

const build = (delivery: Delivery, unit: PlacedUnit) => {
  const skills = [
    ...new Set([...unit.layers.map(buildSkillOf), ...languageSkillsOf(unit.files ?? [])]),
  ];
  const wireframe = unit.layers.includes("wireframe")
    ? "\n\nWrite the end-to-end skeleton red against the wireframe, and return where a person can see the wireframe as `previewUrl` when it has an address. The run asks for the approval."
    : "";
  const done = unit.verification === undefined ? "" : `\n\nIt is done when: ${unit.verification}`;
  return agent(`${unit.id}/build`, {
    ...inWorktree(delivery),
    agent: builderOf(unit.layer),
    returns: Built,
    brief: `Build the ${unit.name} ${unit.layers.length === 1 ? "layer" : "layers"} of ${unit.issue}, test-first, with ${skills.map((skill) => `\`${skill}\``).join(", ")}, on a new \`type/N-slug\` branch cut from \`${unit.below}\`, and commit it. The run checks and reviews it afterwards, so skip your own review loop and pull request.${unit.scope === undefined ? "" : `\n\nScope: ${unit.scope}`}${done}${wireframe}\n\n${delivery.context}\n\n${RULES}`,
  });
};

const fix = (unit: PlacedUnit, attempt: number, thread: AgentThread, wrong: string) =>
  agent(`${unit.id}/fix/${attempt}`, {
    thread,
    returns: Built,
    brief: `Attempt ${attempt} did not approve the work. Correct what follows on the same branch, commit, and return where the branch is now.\n\n${wrong}\n\n${RULES}`,
  });

type Findings = Parameters<typeof listed>[0];

type Inspection =
  | { readonly outcome: "approved"; readonly findings: Findings; readonly round: number }
  | { readonly outcome: "asked"; readonly findings: Findings; readonly round: number }
  /** The budget has no round for this commit. */
  | { readonly outcome: "spent"; readonly findings: Findings }
  | {
      readonly outcome: "refused";
      /** For the builder. */
      readonly wrong: string;
      /** For a person, in Brazilian Portuguese. */
      readonly why: string;
      /** Set when the review itself requested changes. */
      readonly rejected?: Findings;
      /** Set when a review spent a round. */
      readonly round?: number;
    };

/** Check, then review, one commit. Only a pass of both on that very commit approves it. */
const inspect = Effect.fnUntraced(function* (
  delivery: Delivery,
  unit: PlacedUnit,
  attempt: number,
  built: Pick<Built, "repository" | "branch" | "headSha">,
  answers: ReadonlyArray<string>,
) {
  const red = unit.skeletonMayBeRed
    ? " The end-to-end skeleton stays red until the last frontend layer: leave only that out."
    : "";
  const check = yield* agent(`${unit.id}/check/${attempt}`, {
    ...inWorktree(delivery),
    returns: Checked,
    brief: `Run the repository's own local gate, the command its AGENTS.md or contributing guide names, on \`${built.branch}\` at ${built.headSha}.${red} Change nothing. Return the command, its exit code and the head it ran on; a gate that cannot run is a non-zero exit code.\n\n${RULES}`,
  });
  const { command, exitCode, headSha } = check.value;
  if (headSha !== built.headSha) {
    return {
      outcome: "refused",
      wrong: `The check ran on ${headSha}, and you reported ${built.headSha}. Settle the branch on one commit.`,
      why: `o check local rodou em ${headSha}, e não em ${built.headSha}`,
    } satisfies Inspection;
  }
  if (exitCode !== 0) {
    return {
      outcome: "refused",
      wrong: `The local check failed: \`${command}\` exited with ${exitCode}.`,
      why: `o check local falhou (\`${command}\`, saída ${exitCode})`,
    } satisfies Inspection;
  }
  const reviewed = yield* review(`${unit.id}/review/${attempt}`, {
    repository: built.repository,
    branch: built.branch,
    project: delivery.project,
    worktreePath: delivery.worktreePath,
    base: unit.below,
    headSha: built.headSha,
    executionPermitted: true,
    answers,
  });
  if (reviewed.verdict === "refused") {
    return { outcome: "spent", findings: reviewed.findings } satisfies Inspection;
  }
  const { verdict, findings, round } = reviewed;
  if (verdict === "approve") return { outcome: "approved", findings, round } satisfies Inspection;
  if (verdict === "comment") return { outcome: "asked", findings, round } satisfies Inspection;
  if (verdict === "stale") {
    return {
      outcome: "refused",
      wrong: `The branch moved away from ${built.headSha} during the review. Settle it on one commit.`,
      why: `a branch saiu de ${built.headSha} durante a revisão`,
    } satisfies Inspection;
  }
  return {
    outcome: "refused",
    wrong: listed(findings),
    why: `a revisão pediu mudanças\n${listed(findings)}`,
    rejected: findings,
    round,
  } satisfies Inspection;
});

/** Build, then check and review until one commit passes both, within the branch's rounds. */
const develop = Effect.fnUntraced(function* (delivery: Delivery, unit: PlacedUnit) {
  const { value, thread } = yield* build(delivery, unit);
  let built = value;
  const answers: Array<string> = [];
  const attempts = reviewAttempts();
  const what = `Camada ${unit.name}`;
  for (let attempt = 1; ; attempt++) {
    const inspected = yield* inspect(delivery, unit, attempt, built, answers);
    if (inspected.outcome === "approved") {
      return { built, findings: inspected.findings, answers };
    }
    if (inspected.outcome === "spent") {
      return yield* escalateRefusal(`${unit.id}/escalation`, what, inspected.findings);
    }
    const wrong = inspected.outcome === "asked" ? listed(inspected.findings) : inspected.wrong;
    if (attempts.exhausted(built.headSha, inspected.round)) {
      return yield* escalate(`${unit.id}/escalation`, what, wrong);
    }
    if (inspected.outcome === "asked") {
      answers.push(
        yield* askReviewQuestion(`${unit.id}/question/${attempt}`, what, inspected.findings),
      );
    }
    const answer = inspected.outcome === "asked" ? `\n\nA person answered: ${answers.at(-1)}` : "";
    built = (yield* fix(unit, attempt, thread, `${wrong}${answer}`)).value;
  }
});

const approveWireframe = Effect.fnUntraced(function* (layer: PlacedUnit, built: Built) {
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
  layer: PlacedUnit,
  built: Built,
  findings: Findings,
) {
  const { value } = yield* agent(`${layer.id}/pull-request`, {
    ...inWorktree(delivery),
    returns: OpenedByAgent,
    brief: `Open the pull request of \`${built.branch}\` onto \`${layer.below}\`, closing ${layer.issue}, with the \`ahrena-contributing:stacking-pull-requests\` skill and the repository's conventions. Only commit ${built.headSha} passed the local check and the review. If the branch is at any other commit, push and open nothing: return \`pullRequest\` null with the reason. Return the head the pull request has on the forge.\n\n${RULES}`,
  });
  if (value.pullRequest === null || value.headSha !== built.headSha) {
    return yield* stop(
      `Camada ${layer.name}: o PR não corresponde ao commit aprovado ${built.headSha}. ${value.reason}`,
    );
  }
  const published = yield* publishVerdict(
    `${layer.id}/publish`,
    delivery,
    value.pullRequest.url,
    built.headSha,
    "approve",
    findings,
  );
  if (!published) {
    return yield* stop(
      `Camada ${layer.name}: o PR saiu do commit aprovado ${built.headSha} antes de o veredito ser publicado`,
    );
  }
  return { layer: layer.name, ...value.pullRequest, headSha: value.headSha } satisfies OpenedLayer;
});

/** Frontend code with no wireframe under it waits on a person saying that no screen changes. */
export const confirmNoScreenChanges = Effect.fnUntraced(function* (units: ReadonlyArray<Unit>) {
  const kinds = units.flatMap((unit) => unit.layers);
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

/** The units in the framework's order, placed by their lowest layer. */
export const inStackOrder = <U extends Unit>(units: ReadonlyArray<U>) =>
  inFrameworkOrder(
    units.map((unit) => {
      const layers = inFrameworkOrder(unit.layers.map((layer) => ({ layer }))).map(
        ({ layer }) => layer,
      );
      return { ...unit, layers, layer: layers[0]! };
    }),
  );

/** Every unit as a stack of pull requests, lowest first, each on an approved commit. */
export const buildStack = Effect.fnUntraced(function* (
  delivery: Delivery,
  units: ReadonlyArray<Unit>,
) {
  const ordered = inStackOrder(units);
  const frontend = (unit: Unit) => unit.layers.some(isFrontend);
  // The skeleton is written on the wireframe, or without one on the lowest frontend layer, and the
  // last frontend code layer takes it green.
  const wireframeAt = ordered.findIndex((unit) => unit.layer === "wireframe");
  const writtenAt = wireframeAt === -1 ? ordered.findIndex(frontend) : wireframeAt;
  const greenAt = ordered.findLastIndex((unit) => frontend(unit) && unit.layer !== "wireframe");
  const opened: Array<StackedLayer> = [];
  let below = delivery.base;
  for (const [at, unit] of ordered.entries()) {
    const placed: PlacedUnit = {
      ...unit,
      id: `${at + 1}-${unit.layers.join("+")}`,
      name: unit.layers.join(", "),
      below,
      skeletonMayBeRed:
        unit.layer === "wireframe" || (writtenAt !== -1 && at >= writtenAt && at < greenAt),
    };
    const { built, findings, answers } = yield* develop(delivery, placed);
    if (unit.layer === "wireframe") yield* approveWireframe(placed, built);
    const pullRequest = yield* openPullRequest(delivery, placed, built, findings);
    const { repository, branch } = built;
    opened.push({ placed, opened: pullRequest, repository, branch, answers });
    below = branch;
  }
  return opened;
});

/**
 * Move a layer onto the base once the one below it landed. The restack is a new commit, so it is
 * checked, reviewed and published again, and only an approval of it lets it merge.
 */
const restack = Effect.fnUntraced(function* (
  delivery: Delivery,
  { placed, opened, repository, branch, answers }: StackedLayer,
  /** The commit of the layer below that this one was built on. */
  landed: string,
) {
  const at = `${placed.id}/restack`;
  const what = `PR #${opened.number}`;
  const { value } = yield* agent(at, {
    ...inWorktree(delivery),
    returns: Restacked,
    brief: `The layer below ${opened.url} has merged into \`${delivery.base}\`. Restack \`${branch}\` with step 8 of the \`ahrena-contributing:stacking-pull-requests\` skill. If the forge already rebased it (a native stack), fetch its head and push nothing. Otherwise fetch, run \`git rebase --onto origin/${delivery.base} ${landed} ${branch}\`, retarget the pull request to \`${delivery.base}\`, and only then push with \`git push --force-with-lease\`, so the checks of \`${delivery.base}\` run on the new commit. This step may force-push that one branch that way and no other. Either way its base ends as \`${delivery.base}\`. On a conflict, abort the rebase, push nothing, and return \`restacked\` false with the reason in Brazilian Portuguese. Return the head the pull request has on the forge. Merge nothing.\n\n${RULES}`,
  });
  if (!value.restacked) return yield* stop(`${what}: o restack parou. ${value.reason}`);
  const { headSha } = value;
  const inspected = yield* inspect(
    delivery,
    { ...placed, id: at, below: `origin/${delivery.base}` },
    1,
    { repository, branch, headSha },
    answers,
  );
  if (inspected.outcome === "spent") {
    return yield* escalateRefusal(`${at}/escalation`, what, inspected.findings);
  }
  const verdict =
    inspected.outcome === "approved"
      ? ({ verdict: "approve", findings: inspected.findings } as const)
      : inspected.outcome === "asked"
        ? ({ verdict: "comment", findings: inspected.findings } as const)
        : inspected.rejected === undefined
          ? undefined
          : ({ verdict: "request-changes", findings: inspected.rejected } as const);
  if (verdict !== undefined) {
    const published = yield* publishVerdict(
      `${at}/publish`,
      delivery,
      opened.url,
      headSha,
      verdict.verdict,
      verdict.findings,
    );
    if (!published) return yield* stop(`${what}: o PR saiu do commit restackeado ${headSha}`);
  }
  if (inspected.outcome !== "approved") {
    const why =
      inspected.outcome === "asked"
        ? `a revisão ficou com perguntas\n${listed(inspected.findings)}`
        : inspected.why;
    return yield* stop(`${what} restackeado em ${headSha} não foi aprovado: ${why}`);
  }
  return headSha;
});

/** Merge the stack from the bottom up, each layer at a commit review approved and CI passed. */
export const landStack = Effect.fnUntraced(function* (
  delivery: Delivery,
  stack: ReadonlyArray<StackedLayer>,
) {
  for (const [at, layer] of stack.entries()) {
    const under = stack[at - 1];
    const { number, url } = layer.opened;
    const headSha =
      under === undefined
        ? layer.opened.headSha
        : yield* restack(delivery, layer, under.opened.headSha);
    const address = { project: delivery.project, url };
    const standing = yield* pullRequests.wait(`checks/${at + 1}`, address, {
      until: "checks",
      timeout: CHECKS_WITHIN,
    });
    // The wait counts the published verdict as a check, which would pass a commit no CI ran on.
    const ci = yield* step(
      `land/${at + 1}/ci`,
      { returns: PullRequestStanding.fields.checks },
      Effect.map(
        pullRequests.read(address),
        (detail) =>
          standingOf({
            ...detail,
            checks: detail.checks.filter((check) => check.name !== VERDICT_STATUS),
          }).checks,
      ),
    );
    if (ci === "none") {
      return yield* stop(`PR #${number}: nenhum check rodou em ${headSha}, então não há gate`);
    }
    const green =
      Option.isSome(standing) &&
      standing.value.state === "open" &&
      standing.value.checks === "passing" &&
      ci === "passing";
    if (!green) return yield* stop(`PR #${number}: os checks não passaram`);
    const { value } = yield* agent(`land/${at + 1}`, {
      ...inWorktree(delivery),
      returns: Landed,
      brief: `The head ${headSha} of ${url} was approved by review and its required checks are green. Its lower layers are merged. Merge it into \`${delivery.base}\`. First find whether it is in a native stack: \`gh api --paginate repos/{owner}/{repo}/stacks\` lists them, layers bottom first; a 404 means the repository has none.\n- In a native stack: confirm that its head is exactly ${headSha} and that no open layer is below it, then land that layer alone with \`gh stack merge ${number} --yes --squash\`, never \`gh pr merge\`. \`gh stack merge\` has no head pin and reads a bare number as a stack number before a pull request number, so first confirm that no stack has number ${number}.\n- Otherwise: merge the way the repository merges, pinned to that commit (\`gh pr merge --match-head-commit ${headSha}\`).\nIf you cannot tell which kind it is, it is in a native stack and a stack has number ${number} or an open layer is below it, its base is another branch, its head is any other commit, a check is not green, or it conflicts, merge nothing: do not retarget, rebase, update or push; return \`merged\` false with the reason in Brazilian Portuguese. Delete no branch.\n\n${RULES}`,
    });
    if (!value.merged || value.headSha !== headSha) {
      return yield* stop(`PR #${number} não foi mergeado: ${value.reason}`);
    }
  }
});
