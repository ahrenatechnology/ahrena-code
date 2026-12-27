import { OrchestratorMcpFailure, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ArgosRounds from "../../../argosRounds/ArgosRounds.ts";
import { Finding } from "../../../argosRounds/finding.ts";
import { ArgosRound } from "../../../argosRounds/roundBudget.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import { HeadSha, Repository } from "../../../workflows/builtin/review.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const ReviewRoundInput = Schema.Struct({
  action: Schema.Literals(["claim", "publish", "release", "status"]),
  repository: Repository,
  branch: TrimmedNonEmptyString,
  headSha: Schema.optional(HeadSha),
  verdict: Schema.optional(ArgosRound.fields.verdict),
  findings: Schema.optional(Schema.Array(Finding)),
});
export type ReviewRoundInput = typeof ReviewRoundInput.Type;

const Status = Schema.Struct({
  used: Schema.Int,
  max: Schema.Int,
  heads: Schema.Array(Schema.String),
  lastVerdict: Schema.optional(ArgosRound),
});

export const ReviewRoundResult = Schema.Union([ArgosRounds.RoundGrantSchema, Status]);

export const ArgosRoundsToolkit = Toolkit.make(
  Tool.make("ahrena_review_round", {
    description:
      "The Argos review budget of a branch: three distinct heads, shared with the workflow review loop. Before reviewing a head, `claim` it; after, `publish` its verdict and findings. A claim that returns `reviewed` names a head already judged: publish that verdict and those findings on the pull request as they are, review nothing, and call nothing more here, unless the verdict is `comment` and its question has since been answered: then review the head again. If the review settles nothing, `release` your claim; one neither published nor released stops counting after an hour. `granted: false` means the budget is spent: do not review, stop and escalate to a person with `openFindings`. A person resets the budget; an agent cannot. `status` reads what is spent. `headSha` is the full output of `git rev-parse HEAD`.",
    parameters: ReviewRoundInput,
    success: ReviewRoundResult,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      ArgosRounds.ArgosRounds,
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService.ThreadManagementService,
    ],
  }).annotate(Tool.Destructive, false),
);
