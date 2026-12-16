import {
  IssueOperationError,
  IssueUnavailableError,
  type IssueStartDevelopmentInput,
  type IssueStartDevelopmentResult,
  type StartDevelopmentRpcError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { ServerRuntimeStartup } from "../serverRuntimeStartup.ts";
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

const logRefusal = (error: StartDevelopmentRpcError) =>
  error._tag === "IssueOperationError"
    ? Effect.logWarning("issues.startDevelopment refused", {
        causeTag: error._tag,
        operation: error.operation,
        reason: error.reason ?? "none",
      })
    : error._tag === "IssueUnavailableError"
      ? Effect.logWarning("issues.startDevelopment refused", {
          causeTag: error._tag,
          reason: error.reason,
          tracker: error.tracker ?? "none",
        })
      : Effect.void;

export const makeStartDevelopmentHandler = (deps: StartDevelopmentRpcDeps) =>
  Effect.gen(function* () {
    const issueStartDevelopment = yield* IssueStartDevelopment;
    return (
      input: IssueStartDevelopmentInput,
    ): Effect.Effect<IssueStartDevelopmentResult, StartDevelopmentRpcError> => {
      const { modelSelection, creationSource, ...issueKey } = input;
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
                    Effect.andThen(
                      deps.analytics.record("client.turn.requested", deps.originProps),
                    ),
                    Effect.ignore,
                  )
              : Effect.void,
          ),
          Effect.catchTag("ServerRuntimeStartupError", (error) =>
            Effect.logWarning("issues.startDevelopment refused", {
              causeTag: error._tag,
              mode: error.mode,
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
          ),
          Effect.tapError(logRefusal),
          Effect.mapError(toWire),
        );
    };
  });
