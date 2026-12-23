import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  FRAMEWORK_REVISION,
  type ModelSelection,
  type ProjectId,
  type PullRequestState,
  type RuntimeMode,
  type ScopedProjectRef,
  type ScopedThreadRef,
  type ServerProvider,
  supportsFrameworkAgents,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { getMessages, type M, msg } from "gt-react";

import { newMessageId, newThreadId } from "~/lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "~/providerInstances";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readProject } from "~/state/entities";
import { readEnvironment, readEnvironmentProviders } from "~/state/environments";
import { threadEnvironment } from "~/state/threads";
import { DEFAULT_INTERACTION_MODE } from "~/types";

import { toastManager } from "../ui/toast";

export interface PullRequestReviewTarget {
  readonly state: PullRequestState;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly openThread: (ref: ScopedThreadRef) => void;
}

type LaunchTarget = Parameters<typeof threadEnvironment.startTurn.run>[1];

/** What a review start reads and does in the app. */
export interface PullRequestReviewApp {
  readonly messages: () => Promise<M>;
  readonly readProject: (ref: ScopedProjectRef) => Parameters<typeof resolveProjectSettings>[2];
  readonly readServerConfig: (
    environmentId: EnvironmentId,
  ) => NonNullable<ReturnType<typeof readEnvironment>>["serverConfig"] | undefined;
  readonly readProviders: (environmentId: EnvironmentId) => ReadonlyArray<ServerProvider>;
  readonly launch: (target: LaunchTarget) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly showError: (title: string) => void;
}

export const pullRequestReviewApp: PullRequestReviewApp = {
  messages: getMessages,
  readProject: (ref) => readProject(ref) ?? undefined,
  readServerConfig: (environmentId) => readEnvironment(environmentId)?.serverConfig,
  readProviders: (environmentId) => readEnvironmentProviders(environmentId) ?? [],
  launch: (target) =>
    runAtomCommand(appAtomRegistry, threadEnvironment.startTurn, target, {
      label: threadEnvironment.startTurn.label,
      reportFailure: false,
      reportDefect: false,
    }),
  showError: (title) => void toastManager.add({ type: "error", title }),
};

type ReviewBlocker =
  | "no-project"
  | "no-server-config"
  | "catalog-revision"
  | "catalog-disabled"
  | "unsupported-driver";

type ReviewRuntime =
  | { readonly blocker: ReviewBlocker }
  | {
      readonly runtime: {
        readonly modelSelection: ModelSelection;
        readonly runtimeMode: RuntimeMode;
      };
    };

function resolveReviewRuntime(
  { environmentId, projectId }: PullRequestReviewTarget,
  app: PullRequestReviewApp,
): ReviewRuntime {
  const project = app.readProject({ environmentId, projectId });
  const config = app.readServerConfig(environmentId);
  const providers = app.readProviders(environmentId);
  if (!project) return { blocker: "no-project" };
  if (!config) return { blocker: "no-server-config" };
  if (config.frameworkCatalogRevision !== FRAMEWORK_REVISION) {
    return { blocker: "catalog-revision" };
  }
  if (!config.settings.frameworkAgentCatalogEnabled) return { blocker: "catalog-disabled" };
  const { settings } = resolveProjectSettings(config.settings, projectId, project);
  const { selection } = resolveNewThreadModelSelection({
    defaultSelection:
      settings.defaultModelSelection ??
      resolveProjectDefaultProviderModelSelection(providers, config.settings, projectId),
    fallbackSelection: config.settings.fallbackModelSelection ?? null,
    providers,
    settings: config.settings,
    projectId,
    now: Date.now(),
  });
  const driver = providers.find(
    (provider) => provider.instanceId === selection?.instanceId,
  )?.driver;
  if (
    !selection ||
    !driver ||
    !supportsFrameworkAgents(driver, config.frameworkUniversalVersion === 1)
  ) {
    return { blocker: "unsupported-driver" };
  }
  return { runtime: { modelSelection: selection, runtimeMode: settings.defaultRuntimeMode } };
}

async function reportReviewNotStarted(
  code: string,
  { environmentId, projectId }: PullRequestReviewTarget,
  app: PullRequestReviewApp,
): Promise<void> {
  console.error("Pull request review did not start", {
    operation: "orchestration.launchThread",
    code,
    environmentId,
    projectId,
  });
  const m = await app.messages();
  app.showError(m(msg("Could not start the review")));
}

const errorCode = (error: unknown): string =>
  typeof error === "object" && error !== null && "_tag" in error ? String(error._tag) : "unknown";

/** Launches a thread that runs as Argos on the pull request, then opens it. */
export async function startPullRequestReview(
  url: string,
  target: PullRequestReviewTarget,
  app: PullRequestReviewApp,
): Promise<void> {
  const { environmentId, projectId, title } = target;
  const resolved = resolveReviewRuntime(target, app);
  if ("blocker" in resolved) return reportReviewNotStarted(resolved.blocker, target, app);
  const { runtime } = resolved;
  const threadId = newThreadId();
  const result = await app.launch({
    environmentId,
    input: {
      threadId,
      message: { messageId: newMessageId(), role: "user", text: url, attachments: [] },
      ...runtime,
      interactionMode: DEFAULT_INTERACTION_MODE,
      bootstrap: {
        createThread: {
          ...runtime,
          agentSelection: {
            id: "ahrena-engineering-code-review:argos",
            revision: FRAMEWORK_REVISION,
          },
          projectId,
          title: title.trim() || url,
          interactionMode: DEFAULT_INTERACTION_MODE,
          branch: null,
          worktreePath: null,
          createdAt: new Date().toISOString(),
        },
      },
    },
  });
  if (result._tag === "Success") {
    target.openThread(scopeThreadRef(environmentId, threadId));
  } else if (!isAtomCommandInterrupted(result)) {
    await reportReviewNotStarted(errorCode(squashAtomCommandFailure(result)), target, app);
  }
}
