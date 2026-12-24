import {
  type EnvironmentId,
  type ProjectId,
  PullRequestStartReviewError,
  type PullRequestStartReviewInput,
  type PullRequestStartReviewResult,
  type PullRequestState,
  type ScopedThreadRef,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";

import { scopeThreadRef } from "../environment/scoped.ts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "./runtime.ts";

/** The operate scope and the agent catalog; the server refuses without either. */
export function environmentAllowsPullRequestReview(
  canOperate: boolean,
  settings: Pick<ServerSettings, "frameworkAgentCatalogEnabled"> | null | undefined,
): boolean {
  return canOperate && settings?.frameworkAgentCatalogEnabled !== false;
}

export function offersPullRequestReview(
  state: PullRequestState,
  environmentAllows: boolean,
): boolean {
  return state === "open" && environmentAllows;
}

export interface PullRequestReviewRequest {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly url: string;
  readonly creationSource: "web" | "mobile";
}

/** What a menu knows about the pull request it offers to review. */
export type PullRequestReviewSubject = Omit<PullRequestReviewRequest, "creationSource">;

export interface PullRequestReviewEffects<E> {
  readonly start: (target: {
    readonly environmentId: EnvironmentId;
    readonly input: PullRequestStartReviewInput;
  }) => Promise<AtomCommandResult<PullRequestStartReviewResult, E>>;
  readonly openThread: (ref: ScopedThreadRef) => void;
  readonly showError: () => void | Promise<void>;
}

const isRefusal = Schema.is(PullRequestStartReviewError);

// Named fields only: an error's text can carry what the reader should not see.
function failureFields(error: unknown) {
  if (isRefusal(error)) return { code: error.reason, correlationId: error.correlationId };
  const tagged = typeof error === "object" && error !== null && "_tag" in error;
  return { code: tagged ? String(error._tag) : "unknown", correlationId: undefined };
}

// Attempts whose outcome is unknown, by pull request. The server answers a repeated id
// with the thread it already started. Ids only need to differ, not to be secret, and
// Hermes has no `crypto.randomUUID`.
const unsettledRequestIds = new Map<string, string>();
const requestIdPart = Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER).pipe(
  Effect.map((value) => value.toString(36)),
);
const newRequestId = Effect.zipWith(requestIdPart, requestIdPart, (a, b) => `${a}-${b}`);

/** Asks the server to start the review, then opens the thread it returns. */
export async function startPullRequestReview<E>(
  { environmentId, projectId, url, creationSource }: PullRequestReviewRequest,
  effects: PullRequestReviewEffects<E>,
): Promise<void> {
  const attempt = JSON.stringify([environmentId, projectId, url]);
  const clientRequestId = unsettledRequestIds.get(attempt) ?? Effect.runSync(newRequestId);
  unsettledRequestIds.set(attempt, clientRequestId);
  const result = await effects.start({
    environmentId,
    input: { projectId, url, creationSource, clientRequestId },
  });
  if (result._tag === "Success") {
    unsettledRequestIds.delete(attempt);
    effects.openThread(scopeThreadRef(environmentId, result.value.threadId));
    return;
  }
  if (isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  if (isRefusal(error)) unsettledRequestIds.delete(attempt);
  Effect.runSync(
    Effect.logError("Pull request review did not start", {
      operation: "pullRequests.startReview",
      ...failureFields(error),
      environmentId,
      projectId,
    }),
  );
  await effects.showError();
}
