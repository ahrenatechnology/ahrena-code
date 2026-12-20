import { AgentFeedbackKind, AgentFeedbackTrace } from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Code points, as the scrubber caps them, so a valid input stays a valid report after redaction.
const FeedbackText = Schema.String.check(Schema.isMaxCodePoints(300));

/** Turns the outline of a requested report covers at least. */
export const FEEDBACK_TRACE_TURNS = 5;

const reportFields = {
  kind: AgentFeedbackKind,
  subject: Schema.String.annotate({
    description: "Ahrena Code tool name, `t3` command, or `general`.",
  }),
  expected: FeedbackText,
  actual: FeedbackText,
  workaround: FeedbackText.annotate({ description: "What you did instead, or empty." }),
  // Annotate before the default: an annotation after it never reaches the JSON schema.
  userRequested: Schema.Boolean.annotate({ description: "The user asked for this report." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
};

export const FeedbackInput = Schema.Struct({
  ...reportFields,
  turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How many recent turns, counting this one, the problem spans.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});

export const FeedbackTrace = AgentFeedbackTrace;
export type FeedbackTrace = AgentFeedbackTrace;

const storedFields = {
  id: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  source: Schema.Literals(["mcp", "cli"]),
  sent: Schema.Boolean,
};

export const FeedbackReport = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace),
});

export const automaticFeedbackNote = (sent: boolean) =>
  sent
    ? "Queued metadata for delivery, including kind and subject. The report text (expected, actual, workaround), threadId, id and createdAt stayed local. No conversation was sent."
    : "Saved locally. Nothing was sent.";

/** The local report and delivery status for automatic feedback. */
export const FeedbackSubmitResult = Schema.Struct({
  ...reportFields,
  ...storedFields,
  note: Schema.optionalKey(Schema.String),
  trace: Schema.NullOr(FeedbackTrace.mapFields(Struct.omit(["entries"]))),
});

export const FEEDBACK_AWAITING_APPROVAL_NOTE =
  "The user sees this report in a card and chooses there whether to send it and whether to include the conversation. Nothing is sent until they do, and you will not learn their choice. Do not wait for it or send it another way. Call again only if the user asks to change it; that shows a new card.";

/** What `ahrena_feedback` answers for a requested report: shown to the user, not yet sent. */
export const FeedbackAwaitingApproval = Schema.Struct({
  status: Schema.Literal("awaiting_approval"),
  note: Schema.String,
});
export type FeedbackAwaitingApproval = typeof FeedbackAwaitingApproval.Type;

export const FEEDBACK_OFF_MESSAGE =
  "Agent feedback is off. Turn it on in Ahrena Code under Settings > Labs, then try again.";

export class FeedbackOffError extends Schema.TaggedError<FeedbackOffError>()(
  "FeedbackOffError",
  {},
) {
  override get message() {
    return FEEDBACK_OFF_MESSAGE;
  }
}

export type FeedbackSource = "mcp" | "cli";

// Requested reports count when their card is shown, unprompted ones when stored.
export const MAX_REPORTS_PER_TURN = 3;
// Reports from no turn, such as `ahrena feedback`, have no turn to count in.
export const MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR = 10;

// One machine sends a problem (a subject and the failed call it follows) once in this long, so a
// day's reports of a problem count machines. Repeats are kept here and not sent.
export const REPEAT_REPORT_WINDOW_HOURS = 24;

export class FeedbackLimitError extends Schema.TaggedError<FeedbackLimitError>()(
  "FeedbackLimitError",
  { scope: Schema.Literals(["turn", "hour", "cards"]) },
) {
  override get message() {
    switch (this.scope) {
      case "turn":
        return `This turn already sent ${MAX_REPORTS_PER_TURN} agent feedback reports; nothing was sent.`;
      case "cards":
        return `This turn already showed the user ${MAX_REPORTS_PER_TURN} agent feedback reports to approve; nothing was shown.`;
      case "hour":
        return `This machine already sent ${MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR} agent feedback reports outside a turn in the last hour; nothing was sent.`;
    }
  }
}

export class FeedbackNotRequestedError extends Schema.TaggedError<FeedbackNotRequestedError>()(
  "FeedbackNotRequestedError",
  { source: Schema.Literals(["mcp", "cli"]) },
) {
  override get message() {
    return this.source === "cli"
      ? "Agent feedback is set to When I ask: ask your agent in a thread to send it, so you can approve what is sent."
      : "Agent feedback is set to When I ask: send a report only when the user asks for one.";
  }
}

export class FeedbackStorageError extends Schema.TaggedError<FeedbackStorageError>()(
  "FeedbackStorageError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not save agent feedback.";
  }
}

/** The MCP client label `ahrena feedback` signs in with, so its reports count as `cli`. */
export const FEEDBACK_CLI_CLIENT_LABEL = "ahrena feedback cli";

/** Listed `t3` command paths a report may name. */
const AHRENA_CLI_COMMANDS: ReadonlyArray<string> = [
  "ahrena",
  "ahrena help",
  "ahrena serve",
  "ahrena app",
  "ahrena pair",
  "ahrena auth",
  "ahrena auth connect-device",
  "ahrena auth connect-device approve",
  "ahrena auth connect-device list",
  "ahrena auth connect-device revoke",
  "ahrena auth pairing",
  "ahrena auth pairing create",
  "ahrena auth pairing list",
  "ahrena auth pairing revoke",
  "ahrena auth session",
  "ahrena auth session issue",
  "ahrena auth session list",
  "ahrena auth session revoke",
  "ahrena environment",
  "ahrena environment name",
  "ahrena environment link",
  "ahrena environment list",
  "ahrena environment unlink",
  "ahrena mcp",
  "ahrena mcp url",
  "ahrena browser",
  "ahrena browser open",
  "ahrena browser setup",
  "ahrena project",
  "ahrena project add",
  "ahrena project remove",
  "ahrena project rename",
  "ahrena thread",
  "ahrena thread list",
  "ahrena thread start",
  "ahrena thread send",
  "ahrena thread show",
  "ahrena thread configure",
  "ahrena feedback",
  "ahrena feedback list",
  "ahrena workflow",
  "ahrena workflow start",
  "ahrena workflow list",
  "ahrena workflow show",
  "ahrena workflow resume",
  "ahrena workflow cancel",
  "ahrena workflow signal",
  "ahrena workflow withdraw",
  "ahrena workflow questions",
  "ahrena workflow hooks",
  "ahrena workflow store",
  "ahrena workflow store list",
  "ahrena workflow store set",
  "ahrena workflow store delete",
  "ahrena up",
  "ahrena status",
  "ahrena service",
  "ahrena service install",
  "ahrena service restart",
  "ahrena service uninstall",
  "ahrena service status",
  "ahrena service protect",
  "ahrena update",
  "ahrena install",
  "ahrena uninstall",
  "ahrena theme",
  "ahrena theme set",
  "ahrena theme clear",
  "ahrena theme show",
  "ahrena trace",
  "ahrena trace summary",
  "ahrena doctor",
  "ahrena policy",
  "ahrena policy show",
  "ahrena policy check",
  "ahrena policy templates",
  "ahrena policy settings",
  "ahrena triage",
  "ahrena connect",
  "ahrena connect link",
  "ahrena connect login",
  "ahrena connect logout",
  "ahrena connect publish",
  "ahrena connect request",
  "ahrena connect request status",
  "ahrena connect request cancel",
  "ahrena connect status",
  "ahrena connect unlink",
];

export type FeedbackInput = typeof FeedbackInput.Type;
export type FeedbackReport = typeof FeedbackReport.Type;

// The shared resolver knows the presented tools; the prefix covers the rest, such as these.
// Codex also registers `ahrena-code-direct` for Ahrena Code tools it keeps out of Code Mode.
const AHRENA_PREFIX = /^(?:mcp[-_]{1,2})?(?:ahrena|t3)[-_]?code(?:[-_]direct)?(?:_{1,2}|[.:/])/iu;

/** The bare name of a registered Ahrena Code tool however a provider prefixed it, else undefined. */
export const resolveT3ToolName = (name: string, toolNames: ReadonlyArray<string>) => {
  const tool = resolveT3McpToolId(name) ?? name.replace(AHRENA_PREFIX, "");
  if (toolNames.includes(tool)) return tool;
  // OpenCode 2 prefixes tools with `ahrena-code-<thread>_`, underscores and all: the longest name wins.
  if (!/^ahrena-code-/iu.test(name)) return undefined;
  return toolNames
    .filter((candidate) => name.endsWith(`_${candidate}`))
    .toSorted((a, b) => b.length - a.length)[0];
};

/**
 * The stored subject: a Ahrena Code tool, a `t3` command, or `general` for anything else. An agent names
 * what it had trouble with, such as a bundled CLI; refusing that loses the report, and storing it
 * would send its free text.
 */
export const resolveFeedbackSubject = (value: string, toolNames: ReadonlyArray<string>) => {
  const subject = value.trim().replace(/^t3(?= |$)/, "ahrena");
  if (AHRENA_CLI_COMMANDS.includes(subject)) return subject;
  return resolveT3ToolName(subject, toolNames) ?? "general";
};
