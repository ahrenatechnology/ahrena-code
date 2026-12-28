import { TextGenerationError } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import {
  OrchestratorCommandPreviouslyRejectedError,
  OrchestratorDispatchError,
} from "./Orchestrator.ts";

const MAX_REASON_LENGTH = 240;
const MAX_INPUT_LENGTH = 4096;

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "$1 <redacted>"],
  [
    /([A-Za-z0-9]{0,32}[_-]?(?:token|secret|password|passwd|api[_-]?key|authorization|credential)s?)(["']?\s*[=:]\s*["']?)[^\s"',;&}]+/gi,
    "$1$2<redacted>",
  ],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, "<redacted>"],
  [/\b(?:sk|pk|ghp|gho|ghs|xox[abp])[-_][A-Za-z0-9_-]{8,}/g, "<redacted>"],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/gi, "<redacted>@"],
];

const AUTO_ROUTING_UNSUPPORTED = "This provider cannot route in Auto; choose another model.";

const isPreviouslyRejected = Schema.is(OrchestratorCommandPreviouslyRejectedError);
const isDispatchError = Schema.is(OrchestratorDispatchError);
const isTextGenerationError = Schema.is(TextGenerationError);

/** Bounds an orchestrator rejection reason for display and removes anything that looks like a credential. */
export function boundedRejectionReason(reason: string): string {
  const redacted = SECRET_PATTERNS.reduce(
    (text, [pattern, replacement]) => text.replace(pattern, replacement),
    reason.slice(0, MAX_INPUT_LENGTH).replace(/\s+/g, " ").trim(),
  );
  return redacted.length <= MAX_REASON_LENGTH
    ? redacted
    : `${redacted.slice(0, MAX_REASON_LENGTH - 1).trimEnd()}…`;
}

/**
 * The reason of a rejection a retry cannot change, or `undefined` when the failure may be transient.
 *
 * A replayed rejection carries the stored reason. A first-time dispatch error is deterministic only
 * when the orchestrator's own validation produced it: those carry a plain-text cause, while a
 * persistence or projection failure carries the underlying defect.
 */
export function definitiveStartRejectionReason(error: unknown): string | undefined {
  if (isPreviouslyRejected(error)) return boundedRejectionReason(error.detail);
  // Of generation failures only a routing the provider cannot do is definitive; others may pass.
  if (
    isTextGenerationError(error) &&
    error.operation === "generateAutoCoordination" &&
    error.unsupported === true
  )
    return AUTO_ROUTING_UNSUPPORTED;
  if (isDispatchError(error) && typeof error.cause === "string") {
    return boundedRejectionReason(error.cause);
  }
  return undefined;
}
