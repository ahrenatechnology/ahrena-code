import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  IssueClosedError,
  IssueModelRequiredError,
  IssueOperationError,
  IssueTooLongError,
  IssueUnavailableError,
  IssueUnmappedRepositoryError,
  StartDevelopmentFailedError,
  type IssueStateCategory,
  type ModelSelection,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import type { ProviderInstanceEntry } from "~/providerInstances";

import type { StartDevelopmentFailure } from "./StartDevelopmentDialog";

const isStartDevelopmentFailed = Schema.is(StartDevelopmentFailedError);
const isIssueClosed = Schema.is(IssueClosedError);
const isIssueTooLong = Schema.is(IssueTooLongError);
const isIssueModelRequired = Schema.is(IssueModelRequiredError);
const isIssueUnmappedRepository = Schema.is(IssueUnmappedRepositoryError);
const isIssueUnavailable = Schema.is(IssueUnavailableError);
const isIssueOperation = Schema.is(IssueOperationError);

export type StartDevelopmentRejection =
  | { readonly kind: "failed"; readonly failure: StartDevelopmentFailure }
  | { readonly kind: "unmapped" }
  | { readonly kind: "model-required" };

const failed = (failure: StartDevelopmentFailure): StartDevelopmentRejection => ({
  kind: "failed",
  failure,
});

/** Reads the error's fields only: the tracker's own text never reaches the screen. */
export function startDevelopmentRejection(error: unknown): StartDevelopmentRejection {
  if (isStartDevelopmentFailed(error)) {
    if (error.reason === "provider-disabled") return failed({ kind: "provider-disabled" });
    const kind = error.stage === "launch" ? "not-created" : "not-started";
    return failed({ kind, correlationId: error.correlationId });
  }
  if (isIssueClosed(error)) return failed({ kind: "issue-closed" });
  if (isIssueTooLong(error)) return failed({ kind: "issue-too-long" });
  if (isIssueModelRequired(error)) return { kind: "model-required" };
  if (isIssueUnmappedRepository(error)) return { kind: "unmapped" };
  if (isIssueUnavailable(error)) {
    const cause = error.reason === "unauthenticated" ? "unauthenticated" : "unavailable";
    return failed({ kind: "tracker", cause });
  }
  const rateLimited = isIssueOperation(error) && error.reason === "rate-limited";
  return failed({ kind: "tracker", cause: rateLimited ? "rate-limited" : "other" });
}

export function startDevelopmentFailureFields(error: unknown): Record<string, string> {
  const operation = "issues.startDevelopment";
  if (isStartDevelopmentFailed(error)) {
    const { _tag: code, stage, reason, correlationId } = error;
    return { operation, code, stage, reason, correlationId };
  }
  if (isIssueOperation(error) || isIssueUnavailable(error)) {
    const { _tag: code, reason } = error;
    return { operation, code, ...(reason === undefined ? {} : { reason }) };
  }
  if (
    isIssueClosed(error) ||
    isIssueTooLong(error) ||
    isIssueModelRequired(error) ||
    isIssueUnmappedRepository(error)
  ) {
    return { operation, code: error._tag };
  }
  return { operation, code: "unknown" };
}

export function issueStartAction({
  state,
  tracker,
  supported,
  permitted,
}: {
  readonly state: IssueStateCategory;
  readonly tracker: string;
  readonly supported: boolean;
  readonly permitted: boolean;
}): "available" | "forbidden" | "hidden" {
  // The server maps git-host repositories only, so a standalone tracker has nothing to start on.
  if (state === "closed" || !supported || sourceControlClients.find(tracker) === undefined) {
    return "hidden";
  }
  return permitted ? "available" : "forbidden";
}

/** The project the server would start on: the first that serves the issue's repository. */
export function findIssueProject<
  Project extends Pick<EnvironmentProject, "environmentId" | "repositoryIdentity">,
>(
  projects: ReadonlyArray<Project>,
  issue: {
    readonly environmentId: string;
    readonly tracker: string;
    readonly host: string;
    readonly scope: string;
  },
): Project | undefined {
  const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
  return projects.find(
    (project) =>
      project.environmentId === issue.environmentId &&
      sourceControlClients
        .issueBindings(project.repositoryIdentity)
        .some(
          (binding) =>
            binding.tracker === issue.tracker &&
            same(binding.host, issue.host) &&
            same(binding.scope, issue.scope),
        ),
  );
}

export type StartDevelopmentModel =
  | { readonly selection: ModelSelection; readonly isProjectDefault: boolean }
  | { readonly selection: null; readonly reason: "no-default" | "default-unavailable" };

const canRun = (entry: ProviderInstanceEntry) =>
  entry.enabled &&
  entry.installed &&
  entry.isAvailable &&
  entry.snapshot.auth.status !== "unauthenticated";

export function canAnyProviderRun(entries: ReadonlyArray<ProviderInstanceEntry>): boolean {
  return entries.some(canRun);
}

/** `configured` is the default someone chose; an automatic fallback model is not one. */
export function startDevelopmentModel({
  configured,
  picked,
  entries,
}: {
  readonly configured: ModelSelection | null;
  readonly picked: ModelSelection | null;
  readonly entries: ReadonlyArray<ProviderInstanceEntry>;
}): StartDevelopmentModel {
  const isDefault = (selection: ModelSelection) =>
    selection.instanceId === configured?.instanceId && selection.model === configured.model;
  if (picked !== null) {
    // Picking the default back restores the options saved with it.
    return isDefault(picked) && configured !== null
      ? { selection: configured, isProjectDefault: true }
      : { selection: picked, isProjectDefault: false };
  }
  if (configured === null) return { selection: null, reason: "no-default" };
  return entries.some((entry) => entry.instanceId === configured.instanceId && canRun(entry))
    ? { selection: configured, isProjectDefault: true }
    : { selection: null, reason: "default-unavailable" };
}
