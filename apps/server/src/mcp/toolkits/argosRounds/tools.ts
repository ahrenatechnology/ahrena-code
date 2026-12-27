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
      "Argos review budget of a branch: three distinct heads, shared with workflows. `claim` a head before reviewing, `publish` its verdict and findings after. A claim with `reviewed` is judged: publish it on the PR, nothing more, unless it is a `comment` whose question got answered: then review again. `release` a claim that settled nothing, else it lapses in 1h. `granted: false`: budget spent; review nothing, escalate to a person with `openFindings`. Only a person resets it. `status` reads it. `headSha`: full `git rev-parse HEAD`.",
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
