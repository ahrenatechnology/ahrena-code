import { DEFAULT_SERVER_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import { showPullRequestLinkContextMenu } from "./pullRequestLinkContextMenu";

const url = "https://github.com/acme/demo/pull/7";

function fakeApp(choice: "start-review" | null = null) {
  const show = vi.fn(async (_items: ReadonlyArray<{ readonly id: string }>) => choice);
  return {
    show,
    messages: async () => mSource,
    localApi: () => ({ contextMenu: { show } }) as never,
    scopeDenied: () => false,
    readServerConfig: () => ({ settings: DEFAULT_SERVER_SETTINGS }) as never,
    start: vi.fn(async (_target: unknown) =>
      AsyncResult.success({ threadId: ThreadId.make("thread") }),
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
  it("#627/AC-1 starts the review through the server and opens the returned thread", async () => {
    const app = fakeApp("start-review");
    const openThread = vi.fn();
    await openMenu(app, "open", openThread);

    expect(shownIds(app)).toContain("start-review");
    expect(app.start).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      input: {
        projectId: "project",
        url,
        creationSource: "web",
        clientRequestId: expect.any(String),
      },
    });
    expect(openThread).toHaveBeenCalledExactlyOnceWith({
      environmentId: "environment",
      threadId: "thread",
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

  it("#608 offers no review when the agent catalog is disabled", async () => {
    const app = fakeApp();
    const config = {
      settings: { ...DEFAULT_SERVER_SETTINGS, frameworkAgentCatalogEnabled: false },
    };
    await openMenu({ ...app, readServerConfig: () => config as never });
    expect(shownIds(app)).toEqual(["copy-link", "open-external"]);
  });
});
