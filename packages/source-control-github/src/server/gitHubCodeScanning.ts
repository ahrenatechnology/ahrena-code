import {
  CodeScanningAlertSeverity,
  type CodeScanningAlert,
  type CodeScanningAlertInstance,
  type CodeScanningAlertLocation,
} from "@t3tools/contracts";
import { decodeJsonResult } from "@t3tools/shared/schemaJson";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";

const Text = Schema.optional(Schema.NullOr(Schema.String));
const Line = Schema.optional(Schema.NullOr(Schema.Number));

const RawLocation = Schema.Struct({ path: Text, start_line: Line, end_line: Line });

const RawInstance = Schema.Struct({
  ref: Text,
  commit_sha: Text,
  state: Text,
  location: Schema.optional(Schema.NullOr(RawLocation)),
  message: Schema.optional(Schema.NullOr(Schema.Struct({ text: Text }))),
});

const RawAlert = Schema.Struct({
  number: Schema.Number,
  created_at: Schema.String,
  html_url: Schema.String,
  state: Schema.String,
  fixed_at: Text,
  dismissed_at: Text,
  dismissed_reason: Text,
  dismissed_comment: Text,
  rule: Schema.Struct({
    id: Text,
    name: Text,
    description: Text,
    severity: Text,
    security_severity_level: Text,
  }),
  tool: Schema.Struct({ name: Text }),
  most_recent_instance: Schema.optional(Schema.NullOr(RawInstance)),
});
type RawAlert = typeof RawAlert.Type;

const decodeCodeScanningAlertsJson = decodeJsonResult(Schema.Array(RawAlert));
const decodeAlert = decodeJsonResult(RawAlert);
const decodeInstances = decodeJsonResult(Schema.Array(RawInstance));

const isSeverity = Schema.is(CodeScanningAlertSeverity);

/** Rule, dismissal and instance text is written by others, unbounded; a longer one is cut and marked. */
const TEXT_CHARS = 4_000;

const cut = (text: string | null | undefined) => (text == null ? null : text.slice(0, TEXT_CHARS));
const isCut = (text: string | null | undefined) => text != null && text.length > TEXT_CHARS;

function location(
  raw: typeof RawLocation.Type | null | undefined,
): CodeScanningAlertLocation | null {
  if (raw == null || raw.path == null) return null;
  return { path: raw.path, startLine: raw.start_line ?? null, endLine: raw.end_line ?? null };
}

function instance(raw: typeof RawInstance.Type): CodeScanningAlertInstance {
  return {
    ref: raw.ref ?? null,
    commitSha: raw.commit_sha ?? null,
    state: raw.state ?? null,
    location: location(raw.location),
    message: cut(raw.message?.text),
    ...(isCut(raw.message?.text) ? { messageTruncated: true as const } : {}),
  };
}

function toCodeScanningAlert(raw: RawAlert): CodeScanningAlert {
  const severity = raw.rule.security_severity_level ?? raw.rule.severity ?? null;
  const recent = raw.most_recent_instance ?? null;
  return {
    number: raw.number,
    ruleId: raw.rule.id ?? raw.rule.name ?? "",
    ruleDescription: cut(raw.rule.description),
    ...(isCut(raw.rule.description) ? { ruleDescriptionTruncated: true as const } : {}),
    toolName: raw.tool.name ?? "",
    severity: severity !== null && isSeverity(severity) ? severity : null,
    // The REST API still answers "closed" for alerts fixed before "fixed" existed.
    state: raw.state === "dismissed" ? "dismissed" : raw.state === "open" ? "open" : "fixed",
    location: location(recent?.location),
    ref: recent?.ref ?? null,
    commitSha: recent?.commit_sha ?? null,
    createdAt: raw.created_at,
    fixedAt: raw.fixed_at ?? null,
    dismissedAt: raw.dismissed_at ?? null,
    dismissedReason: raw.dismissed_reason ?? null,
    dismissedComment: cut(raw.dismissed_comment),
    ...(isCut(raw.dismissed_comment) ? { dismissedCommentTruncated: true as const } : {}),
    url: raw.html_url,
  };
}

export const decodeAlertsPage = (raw: string) =>
  Result.map(decodeCodeScanningAlertsJson(raw), (alerts) => alerts.map(toCodeScanningAlert));
export const decodeAlertJson = (raw: string) => Result.map(decodeAlert(raw), toCodeScanningAlert);
export const decodeInstancesJson = (raw: string) =>
  Result.map(decodeInstances(raw), (instances) => instances.map(instance));

export class GitHubCodeScanningUnavailableError extends Schema.TaggedError<GitHubCodeScanningUnavailableError>()(
  "GitHubCodeScanningUnavailableError",
  {
    repository: Schema.String,
    reason: Schema.Literals(["not-enabled", "no-access"]),
  },
) {
  override get message(): string {
    return this.reason === "not-enabled"
      ? `Code scanning is not enabled for ${this.repository}, or it has no analysis yet.`
      : `This credential cannot read code scanning alerts for ${this.repository}: it needs the security_events scope, or the code scanning alerts read permission.`;
  }
}

const isResponseError = Schema.is(GitHubRequestPolicy.GitHubApiResponseError);
const isNotFoundError = Schema.is(GitHubRequestPolicy.GitHubApiNotFoundError);
const NOT_ENABLED = /advanced security|not enabled|no analysis found/i;
const NO_SUCH_ALERT = /no alert found/i;

/**
 * Why GitHub refused a code scanning read, in our words; any other failure, quota included, is
 * left as it was.
 */
export function codeScanningFailure<E>(
  repository: string,
  error: E,
): E | GitHubCodeScanningUnavailableError {
  const refused =
    (isResponseError(error) && (error.status === 403 || error.status === 404)) ||
    isNotFoundError(error);
  if (!refused) return error;
  const messages = (error as { readonly githubErrors?: ReadonlyArray<string> }).githubErrors ?? [];
  if (messages.some((text) => NO_SUCH_ALERT.test(text))) return error;
  return new GitHubCodeScanningUnavailableError({
    repository,
    reason: messages.some((text) => NOT_ENABLED.test(text)) ? "not-enabled" : "no-access",
  });
}
