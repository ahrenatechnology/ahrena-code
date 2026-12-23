import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  FRAMEWORK_REVISION,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import { showPullRequestLinkContextMenu } from "./pullRequestLinkContextMenu";
import type { PullRequestReviewApp } from "./pullRequestReview";

const url = "https://github.com/acme/demo/pull/7";
const modelSelection = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" };

function fakeApp(choice: "start-review" | null = null) {
  const show = vi.fn(async (_items: ReadonlyArray<{ readonly id: string }>) => choice);
  return {
    show,
    messages: async () => mSource,
    localApi: () => ({ contextMenu: { show } }) as never,
    scopeDenied: () => false,
    readProject: () => ({}) as ReturnType<PullRequestReviewApp["readProject"]>,
    readServerConfig: () =>
      ({
        frameworkCatalogRevision: FRAMEWORK_REVISION,
        settings: { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: modelSelection },
      }) as never,
    readProviders: () => [
      {
        instanceId: modelSelection.instanceId,
        driver: ProviderDriverKind.make("claudeAgent"),
      } as never,
    ],
    launch: vi.fn(async (_target: unknown): Promise<AtomCommandResult<unknown, unknown>> =>
      AsyncResult.success(undefined),
    ),
    showError: vi.fn(),
  };
}

function openMenu(
  app: ReturnType<typeof fakeApp>,
  pullRequestState: "open" | "merged" | "closed" = "open",
  openThread = vi.fn(),
) {
  return showPullRequestLinkContextMenu(
    {
      url,
      openLabel: "Open on GitHub",
      position: { x: 0, y: 0 },
      source: "mouse",
      review: {
        state: pullRequestState,
        title: "Add a thing",
        environmentId: EnvironmentId.make("environment"),
        projectId: ProjectId.make("project"),
        openThread,
      },
    },
    app,
  );
}

const shownIds = (app: ReturnType<typeof fakeApp>) =>
  app.show.mock.calls.flatMap(([items]) => items.map((item) => item.id));

describe("pull request context menu review", () => {
  it("#608/AC-1 launches an Argos thread on the pull request URL and opens it", async () => {
    const app = fakeApp("start-review");
    const openThread = vi.fn();
    await openMenu(app, "open", openThread);

    expect(shownIds(app)).toContain("start-review");
    expect(app.launch).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: expect.objectContaining({
        message: expect.objectContaining({ text: url }),
        bootstrap: {
          createThread: expect.objectContaining({
            agentSelection: {
              id: "ahrena-engineering-code-review:argos",
              revision: FRAMEWORK_REVISION,
            },
            projectId: "project",
            title: "Add a thing",
            modelSelection,
          }),
        },
      }),
    });
    expect(openThread).toHaveBeenCalledWith({
      environmentId: "environment",
      threadId: expect.any(String),
    });
  });

  it.each(["merged", "closed"] as const)(
    "#608/AC-2 offers no review on a %s pull request",
    async (pullRequestState) => {
      const app = fakeApp();
      await openMenu(app, pullRequestState);
      expect(shownIds(app)).toEqual(["copy-link", "open-external"]);
    },
  );

  it.each([
    [
      "the launch fails",
      {
        launch: vi.fn(async (_target: unknown): Promise<AtomCommandResult<unknown, unknown>> =>
          AsyncResult.failure(Cause.fail(new Error("internal detail"))),
        ),
      },
    ],
    ["no project resolves", { readProject: () => undefined }],
  ])("#608/AC-3 says the review could not start when %s", async (_case, override) => {
    const app = { ...fakeApp("start-review"), ...override };
    const openThread = vi.fn();
    using log = vi.spyOn(console, "error").mockImplementation(() => {});
    await openMenu(app, "open", openThread);

    expect(app.showError).toHaveBeenCalledExactlyOnceWith("Could not start the review");
    expect(openThread).not.toHaveBeenCalled();
    expect(JSON.stringify(log.mock.calls)).not.toContain("internal detail");
  });
});
