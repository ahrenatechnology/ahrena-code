import {
  AHRENA_AUTO_ID,
  OrchestratorMcpFailure,
  type OrchestrationV2Run,
  type ProjectId,
  type RunId,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { autoRunCarriesGuard } from "../../../ahrena/autoOutcome.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import type * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller } from "../../threadAccess.ts";
import {
  HtmlExportToolkit,
  HtmlPreviewToolkit,
  HtmlRenderToolkit,
  type HtmlToolkit,
} from "./tools.ts";

const INVALID_PAGE_ERRORS = new Set([
  "HtmlRenderFileError",
  "HtmlRenderFileNotFoundError",
  "HtmlRenderFileTooLargeError",
  "HtmlRenderImagesNotFoundError",
  "HtmlRenderImageTooLargeError",
  "HtmlRenderPageTooLargeError",
  "HtmlRenderViewportHeightError",
]);

const toFailure = (error: { readonly _tag: string; readonly message: string }) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "HtmlRenderLocalImagesDeniedError"
        ? "capability_denied"
        : INVALID_PAGE_ERRORS.has(error._tag)
          ? "invalid_request"
          : "orchestration_error",
    message: error.message,
  });

// An export reports only these, each with text this server wrote. Anything else (an install, a host
// or a store failure) is a generic failure: no dependency's error text reaches the caller.
const EXPORT_REFUSALS = new Set(["HtmlExportPathRefusedError"]);
const EXPORT_REQUEST_ERRORS = new Set([
  "HtmlExportOutputExistsError",
  "HtmlExportPathNotAbsoluteError",
  "HtmlRenderFileError",
  "HtmlRenderFileNotFoundError",
  "HtmlRenderFileTooLargeError",
  "HtmlRenderPrepareError",
  "HtmlRenderLocalImagesDeniedError",
  "HtmlRenderImagesNotFoundError",
  "HtmlRenderImageTooLargeError",
  "HtmlRenderPageTooLargeError",
  "HtmlRenderViewportHeightError",
]);

const toExportFailure = (error: { readonly _tag: string; readonly message: string }) =>
  EXPORT_REFUSALS.has(error._tag)
    ? new OrchestratorMcpFailure({ code: "capability_denied", message: error.message })
    : EXPORT_REQUEST_ERRORS.has(error._tag) || error._tag === "HtmlRenderBrowserError"
      ? new OrchestratorMcpFailure({
          code: error._tag === "HtmlRenderBrowserError" ? "orchestration_error" : "invalid_request",
          message: error.message,
        })
      : new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "The export could not be completed.",
        });

// The server reads the file, and each local image the page names, for the caller, so only a thread
// that reads files without asking may pass a path or name a local image; a supervised thread
// passes the HTML and image data its provider already let it read.
const pageSource = Effect.fn("HtmlToolkit.pageSource")(function* (input: {
  readonly html?: string | undefined;
  readonly path?: string | undefined;
}) {
  const { limits } = yield* loadCaller();
  const localImages = limits.runtimeMode === "full-access";
  if (input.html !== undefined && input.path === undefined) {
    return { html: input.html, localImages };
  }
  if (input.path === undefined || input.html !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Pass exactly one of html or path.",
    });
  }
  if (!localImages) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Pass html instead of path: only full-access threads may pass a path.",
    });
  }
  return { path: input.path, localImages };
});

// A thread that asks before it acts has html_preview pre-approved, so the page it measures gets no
// route out: a page that names a public host would otherwise reach it without a prompt.
export const previewNetworkFor = (runtimeMode: RuntimeMode): "public" | "none" =>
  runtimeMode === "approval-required" ? "none" : "public";

// The calling thread's working directory, derived as the runtime policy derives it
// (orchestration-v2/RuntimePolicy.ts): its worktree, else its project's workspace root. It decides
// which scratch folder is a write root, so the caller's own is the only one. Undefined when the
// caller has no thread or no folder can be named, and then no scratch folder is a root.
const callerWorkingDirectory = Effect.fn("HtmlToolkit.callerWorkingDirectory")(function* (
  caller: { readonly worktreePath: string | null; readonly projectId: ProjectId } | undefined,
) {
  if (caller === undefined) return undefined;
  if (caller.worktreePath !== null) return caller.worktreePath;
  const projects = yield* ProjectService.ProjectService;
  const project = yield* projects
    .getById(caller.projectId)
    .pipe(Effect.orElseSucceed(() => Option.none()));
  return Option.isSome(project) ? project.value.workspaceRoot : undefined;
});

// Claude pre-approves this tool in every mode, so no prompt stands before the server reads a page.
// Only a full-access thread, or an Ahrena Auto thread whose active run carries the PreToolUse guard
// (`autoRunCarriesGuard`, the predicate that installs it), may pass a page path. A turn that cannot
// have the guard is refused at its start, so a run that carries it here is judged on this very call.
export const mayExportFromPath = (input: {
  readonly caller:
    | {
        readonly runtimeMode: RuntimeMode;
        readonly agentSelection?: { readonly id: string } | null | undefined;
      }
    | undefined;
  readonly run:
    | {
        readonly userMessageId: string;
        readonly autoSpecialistInteraction?: OrchestrationV2Run["autoSpecialistInteraction"];
      }
    | undefined;
  readonly userFiles: boolean;
}): boolean => {
  const { caller, run, userFiles } = input;
  if (caller === undefined) return false;
  if (caller.runtimeMode === "full-access") return true;
  return (
    caller.agentSelection?.id === AHRENA_AUTO_ID &&
    run !== undefined &&
    autoRunCarriesGuard(run.autoSpecialistInteraction, run.userMessageId, { userFiles })
  );
};

// The caller's active run, or undefined when it has none or cannot be read (fail closed).
const activeRunOf = Effect.fn("HtmlToolkit.activeRunOf")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "getThreadRecords">,
  caller: { readonly id: ThreadId; readonly activeRunId: RunId | null } | undefined,
) {
  if (caller === undefined || caller.activeRunId === null) return undefined;
  const { runs } = yield* threads
    .getThreadRecords(caller.id, ["runs"], { runIds: [caller.activeRunId] })
    .pipe(Effect.orElseSucceed(() => ({ runs: [] as ReadonlyArray<OrchestrationV2Run> })));
  return runs.find((run) => run.id === caller.activeRunId);
});

const handlers = {
  // Local-file access limits this host browser to Ahrena-launched agents.
  html_preview: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const source = yield* pageSource(input);
      const { limits } = yield* loadCaller();
      const { png, ...preview } = yield* htmlRender
        .preview({
          ...source,
          network: previewNetworkFor(limits.runtimeMode),
          threadId: scope.thread?.threadId,
          width: input.width,
          appearance: input.appearance,
        })
        .pipe(Effect.mapError(toFailure));
      return {
        ...preview,
        screenshot: {
          mimeType: "image/png" as const,
          data: png,
          width: preview.width,
          height: preview.capturedHeight,
        },
      };
    }),
  ),
  html_render: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { thread } = yield* McpInvocationContext.requireThreadScope(scope, "html_render");
      const htmlRender = yield* HtmlRender.HtmlRender;
      const source = yield* pageSource(input);
      const reference = yield* htmlRender
        .publish({ ...source, threadId: thread.threadId, title: input.title, height: input.height })
        .pipe(Effect.mapError(toFailure));
      return {
        htmlRender: reference,
        message:
          "Shown to the reader above your reply. Don't mention or describe the page; reply with only what it doesn't already say.",
      };
    }),
  ),
  // The paths are judged by the server with the write policy; `mayExportFromPath` says who may have the page read.
  html_export: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const htmlRender = yield* HtmlRender.HtmlRender;
      const { scope, caller, threads } = yield* loadCaller();
      const run = yield* activeRunOf(threads, caller);
      if (!mayExportFromPath({ caller, run, userFiles: scope.capabilities.has("user-files") })) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message:
            "html_export reads the page for you, so only a full-access thread or an Ahrena Auto turn the runtime guards may use it.",
        });
      }
      const exported = yield* htmlRender
        .exportDocument({
          cwd: yield* callerWorkingDirectory(caller),
          path: input.htmlPath,
          outputPath: input.outputPath,
          format: input.format,
        })
        .pipe(Effect.mapError(toExportFailure));
      return {
        path: exported.path,
        format: exported.format,
        bytes: exported.bytes,
        message: "Created. Tell the reader this path.",
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof HtmlToolkit.tools>;

export const layerPreview = McpToolAccess.toLayer(HtmlPreviewToolkit, {
  html_preview: handlers.html_preview,
});

export const layerRender = McpToolAccess.toLayer(HtmlRenderToolkit, {
  html_render: handlers.html_render,
});

export const layerExport = McpToolAccess.toLayer(HtmlExportToolkit, {
  html_export: handlers.html_export,
});
