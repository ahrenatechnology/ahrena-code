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

import { type PullRequestReviewApp, startPullRequestReview } from "./pullRequestReview";

const modelSelection = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "opus" };
const serverConfig = {
  frameworkCatalogRevision: FRAMEWORK_REVISION,
  settings: { ...DEFAULT_SERVER_SETTINGS, defaultModelSelection: modelSelection },
};

const fakeApp = (): PullRequestReviewApp => ({
  messages: async () => mSource,
  readProject: () => ({}) as ReturnType<PullRequestReviewApp["readProject"]>,
  readServerConfig: () => serverConfig as never,
  readProviders: () => [
    {
      instanceId: modelSelection.instanceId,
      driver: ProviderDriverKind.make("claudeAgent"),
    } as never,
  ],
  launch: async (): Promise<AtomCommandResult<unknown, unknown>> => AsyncResult.success(undefined),
  showError: vi.fn(),
});

const failures: ReadonlyArray<readonly [string, Partial<PullRequestReviewApp>]> = [
  [
    "LaunchError",
    {
      launch: async () =>
        AsyncResult.failure(Cause.fail({ _tag: "LaunchError", message: "secret path" })),
    },
  ],
  ["no-project", { readProject: () => undefined }],
  ["no-server-config", { readServerConfig: () => undefined }],
  [
    "catalog-revision",
    { readServerConfig: () => ({ ...serverConfig, frameworkCatalogRevision: "old" }) as never },
  ],
  [
    "catalog-disabled",
    {
      readServerConfig: () =>
        ({
          ...serverConfig,
          settings: { ...serverConfig.settings, frameworkAgentCatalogEnabled: false },
        }) as never,
    },
  ],
  ["unsupported-driver", { readProviders: () => [] }],
];

describe("startPullRequestReview", () => {
  it.each(failures)("#608/AC-3 says the review could not start: %s", async (code, override) => {
    const app = { ...fakeApp(), ...override };
    const openThread = vi.fn();
    using log = vi.spyOn(console, "error").mockImplementation(() => {});

    await startPullRequestReview(
      "https://github.com/acme/demo/pull/7",
      {
        state: "open",
        title: "Add a thing",
        environmentId: EnvironmentId.make("environment"),
        projectId: ProjectId.make("project"),
        openThread,
      },
      app,
    );

    expect(app.showError).toHaveBeenCalledExactlyOnceWith("Could not start the review");
    expect(openThread).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledExactlyOnceWith("Pull request review did not start", {
      operation: "orchestration.launchThread",
      code,
      environmentId: "environment",
      projectId: "project",
    });
  });
});
