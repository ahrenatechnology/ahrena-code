import {
  IssueOperationError,
  IssueUnavailableError,
  type IssueStartDevelopmentInput,
  type IssueStartDevelopmentResult,
  type StartDevelopmentRpcError,
  type ThreadIssueKey,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { ServerRuntimeStartup, ServerRuntimeStartupError } from "../serverRuntimeStartup.ts";
import type { AnalyticsService } from "../telemetry/AnalyticsService.ts";
import { IssueStartDevelopment } from "./IssueStartDevelopment.ts";

export interface StartDevelopmentRpcDeps {
  readonly startup: Pick<ServerRuntimeStartup["Service"], "enqueueCommand">;
  readonly analytics: Pick<AnalyticsService["Service"], "record">;
  readonly originProps: Readonly<Record<string, unknown>>;
}

// A tracker's detail can carry the tool's stderr: a path, a token. Only what this module wrote leaves.
const OWN_DETAIL_OPERATIONS: ReadonlySet<string> = new Set(["startDevelopment", "linkedSessions"]);

const safeDetail = (error: IssueOperationError): string => {
  if (OWN_DETAIL_OPERATIONS.has(error.operation)) return error.detail;
  switch (error.reason) {
    case "not-found":
      return "The issue could not be found.";
    case "rate-limited":
      return "The issue tracker is limiting requests; try again later.";
    case "read-only":
      return "This issue cannot be changed from here.";
    case undefined:
      return "The issue tracker request failed.";
  }
};

const toWire = (error: StartDevelopmentRpcError): StartDevelopmentRpcError => {
  switch (error._tag) {
    case "IssueOperationError":
      return new IssueOperationError({
        operation: error.operation,
        detail: safeDetail(error),
        ...(error.reason === undefined ? {} : { reason: error.reason }),
        ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
      });
    case "IssueUnavailableError":
      return new IssueUnavailableError({
        reason: error.reason,
        ...(error.tracker === undefined ? {} : { tracker: error.tracker }),
      });
    default:
      return error;
  }
};

// Names the issue and what refused, never the tracker's detail.
// A startup refusal logs itself below, with its mode.
const logRefusal =
  (issue: ThreadIssueKey) => (error: StartDevelopmentRpcError | ServerRuntimeStartupError) =>
    error._tag === "IssueOperationError"
      ? Effect.logWarning("issues.startDevelopment refused", {
          causeTag: error._tag,
          operation: error.operation,
          reason: error.reason ?? "none",
          ...issue,
        })
      : error._tag === "IssueUnavailableError"
        ? Effect.logWarning("issues.startDevelopment refused", {
            causeTag: error._tag,
            reason: error.reason,
            unavailableTracker: error.tracker ?? "none",
            ...issue,
          })
        : Effect.void;

export const makeStartDevelopmentHandler = Effect.fn("makeStartDevelopmentHandler")(function* (
  deps: StartDevelopmentRpcDeps,
) {
  const issueStartDevelopment = yield* IssueStartDevelopment;
  return (
    input: IssueStartDevelopmentInput,
  ): Effect.Effect<IssueStartDevelopmentResult, StartDevelopmentRpcError> => {
    const { modelSelection, creationSource, ...issueKey } = input;
    const issue = {
      tracker: issueKey.tracker,
      host: issueKey.host,
      scope: issueKey.scope,
      key: issueKey.key,
    };
    return deps.startup
      .enqueueCommand(
        issueStartDevelopment.startDevelopment({
          ...issueKey,
          modelSelection: modelSelection ?? null,
          creationSource: creationSource ?? "web",
        }),
      )
      .pipe(
        Effect.tap((result) =>
          result.started
            ? deps.analytics
                .record("client.thread.started", {
                  ...deps.originProps,
                  workspaceStrategy: "root",
                })
                .pipe(
                  Effect.andThen(deps.analytics.record("client.turn.requested", deps.originProps)),
                  Effect.ignore,
                )
            : Effect.void,
        ),
        Effect.tapError(logRefusal(issue)),
        Effect.catchTags({
          ServerRuntimeStartupError: (error) =>
            Effect.logWarning("issues.startDevelopment refused", {
              causeTag: error._tag,
              mode: error.mode,
              ...issue,
            }).pipe(
              Effect.andThen(
                Effect.fail(
                  new IssueOperationError({
                    operation: "startDevelopment",
                    detail: "The server is not ready to start development.",
                  }),
                ),
              ),
            ),
        }),
        Effect.mapError(toWire),
      );
  };
});
