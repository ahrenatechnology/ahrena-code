import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { AHRENA_MCP_TOOL_NAMES } from "@t3tools/shared/t3McpToolPresentation";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/** Capability ids of the framework's `github-capabilities` rule, and the tool that answers each. */
const CAPABILITY_TOOLS = {
  "pull_request.read": "pull_request_read",
  "pull_request.checks": "pull_request_read",
  "pull_request.list": "pull_request_list",
  "pull_request.create": "pull_request_create",
  "pull_request.update": "pull_request_update",
  "pull_request.comment": "pull_request_respond",
  "pull_request.review": "pull_request_review",
  "pull_request.merge": "pull_request_merge",
  "ci.runs": "ci_runs",
  "ci.logs": "ci_logs",
  "issue.list": "list_issues",
  "issue.read": "read_issue",
  "issue.relations": "issue_relations",
  "issue.create": "create_issue",
  "issue.update": "issue_update",
  "issue.comment": "comment_on_issue",
  "issue.set_state": "set_issue_state",
  "repository.read": "repository_read",
  "api.read": "github_api_read",
};

const APP_TOOL_PREFIX = "mcp__ahrena-code__";

const JsonObject = Schema.Record(Schema.String, Schema.Unknown);
const SettingsJson = fromJsonStringPretty(JsonObject);
const decodeSettings = Schema.decodeUnknownResult(SettingsJson);
const decodeCapabilities = Schema.decodeUnknownResult(JsonObject);
const encodeSettings = Schema.encodeEffect(SettingsJson);

// The presentation table is compile-checked to cover every served toolkit tool, and loads no adapter.
const isServed = (tool: unknown) =>
  typeof tool === "string" &&
  tool.startsWith(APP_TOOL_PREFIX) &&
  AHRENA_MCP_TOOL_NAMES.has(tool.slice(APP_TOOL_PREFIX.length));

const isOwnedByApp = (value: unknown) =>
  typeof value === "string" && value.startsWith(APP_TOOL_PREFIX);

/** The merged map, or null when the file already says what it should. */
const mergeCapabilities = (current: Readonly<Record<string, unknown>>) => {
  const next = new Map(Object.entries(current));
  let changed = false;
  for (const [id, value] of next) {
    if (isOwnedByApp(value) && !isServed(value)) {
      next.delete(id);
      changed = true;
    }
  }
  for (const [id, tool] of Object.entries(CAPABILITY_TOOLS)) {
    const wanted = `${APP_TOOL_PREFIX}${tool}`;
    const value = next.get(id);
    if (!isServed(wanted) || value === wanted) continue;
    if (value !== undefined && !isOwnedByApp(value)) continue;
    next.set(id, wanted);
    changed = true;
  }
  return changed ? Object.fromEntries(next) : null;
};

const mergeIntoSettingsFile = Effect.fn("ahrena.mergeIntoSettingsFile")(function* (
  filePath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const contents = yield* fs.readFileString(filePath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed("{}"),
    ),
  );
  const settings = decodeSettings(contents);
  const capabilities = Result.isSuccess(settings)
    ? decodeCapabilities(
        settings.success.capabilities === undefined ? {} : settings.success.capabilities,
      )
    : settings;
  if (Result.isFailure(settings) || Result.isFailure(capabilities)) {
    // No cause: a parse error quotes the file, which may hold private values.
    return yield* Effect.logWarning("Skipped GitHub capabilities: cannot merge the file", {
      path: filePath,
    });
  }
  const merged = mergeCapabilities(capabilities.success);
  if (merged === null) return;
  yield* writeFileStringAtomically({
    filePath,
    contents: `${yield* encodeSettings({ ...settings.success, capabilities: merged })}\n`,
  });
});

/**
 * Tells the Ahrena framework which app tool answers each GitHub capability. It never fails: an
 * agent without the entry runs `gh`, which is not worth a failed or stalled server start.
 */
export const writeGitHubCapabilities = Effect.fn("ahrena.writeGitHubCapabilities")(function* () {
  const path = yield* Path.Path;
  const filePath = path.join(yield* HostProcess.HomeDirectory, ".ahrena", "settings.json");
  yield* mergeIntoSettingsFile(filePath).pipe(
    Effect.timeout("5 seconds"),
    Effect.catch((cause) =>
      Effect.logWarning("Failed to write GitHub capabilities", { path: filePath, cause }),
    ),
  );
});
