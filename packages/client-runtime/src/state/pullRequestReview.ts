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

/** Asks the server to start the review, then opens the thread it returns. */
export async function startPullRequestReview<E>(
  { environmentId, projectId, url, creationSource }: PullRequestReviewRequest,
  effects: PullRequestReviewEffects<E>,
): Promise<void> {
  const result = await effects.start({
    environmentId,
    input: { projectId, url, creationSource },
  });
  if (result._tag === "Success") {
    effects.openThread(scopeThreadRef(environmentId, result.value.threadId));
    return;
  }
  if (isAtomCommandInterrupted(result)) return;
  Effect.runSync(
    Effect.logError("Pull request review did not start", {
      operation: "pullRequests.startReview",
      ...failureFields(squashAtomCommandFailure(result)),
      environmentId,
      projectId,
    }),
  );
  await effects.showError();
}
