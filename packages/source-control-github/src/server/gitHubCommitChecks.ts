import type { PullRequestCheckStatus } from "@t3tools/contracts";
import type { ProviderCheck } from "@t3tools/source-control-core/server/PullRequestProvider";
import { decodeJsonResult } from "@t3tools/shared/schemaJson";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const Text = Schema.optional(Schema.NullOr(Schema.String));

const RawCheckRun = Schema.Struct({
  name: Schema.String,
  status: Text,
  conclusion: Text,
  html_url: Text,
  details_url: Text,
  output: Schema.optional(Schema.NullOr(Schema.Struct({ title: Text }))),
});

const decodeCheckRuns = decodeJsonResult(Schema.Struct({ check_runs: Schema.Array(RawCheckRun) }));
const decodeBranchRef = decodeJsonResult(
  Schema.Struct({ object: Schema.Struct({ sha: Schema.String }) }),
);

function checkRunStatus(run: typeof RawCheckRun.Type): PullRequestCheckStatus {
  if (run.status !== undefined && run.status !== null && run.status !== "completed") {
    return "pending";
  }
  switch (run.conclusion) {
    case "success":
      return "success";
    case "failure":
    case "timed_out":
    case "startup_failure":
      return "failure";
    case "cancelled":
      return "cancelled";
    case "skipped":
      return "skipped";
    case "action_required":
      return "action-required";
    default:
      return "neutral";
  }
}

export const decodeCommitCheckRuns = (raw: string) =>
  Result.map(decodeCheckRuns(raw), ({ check_runs }) =>
    check_runs.flatMap((run): ReadonlyArray<ProviderCheck> => {
      const name = run.name.trim();
      return name === ""
        ? []
        : [
            {
              name,
              status: checkRunStatus(run),
              description: run.output?.title ?? null,
              url: run.html_url ?? run.details_url ?? null,
            },
          ];
    }),
  );

export const decodeBranchHead = (raw: string) =>
  Result.map(decodeBranchRef(raw), ({ object }) => object.sha.toLowerCase());

const FULL_SHA = /^[0-9a-f]{40}$/i;

/** A full SHA names its commit; anything else is a branch whose head is read first. */
export const isFullSha = (ref: string) => FULL_SHA.test(ref);
