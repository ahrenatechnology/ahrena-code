import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  IssueTrackerKind,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  StartDevelopmentFailedError,
  ThreadId,
  type IssueLinkedThreadsResult,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { appAtomRegistry } from "~/rpc/atomRegistry";

import { act, render } from "../../../test/render";
import { toastManager } from "../ui/toast";

const world = vi.hoisted(() => ({
  start: vi.fn(),
  navigate: vi.fn(async () => {}),
  threadShell: vi.fn(async (_ref: unknown) => true),
  settings: null as unknown,
  threads: [] as Array<unknown>,
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the assertion is the thread route the connected block asks for; the test router has no such route.
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: (() => world.navigate) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the start command is the wire seam this layer is driven through.
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => world.start) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- environment settings come from a live server connection.
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => world.settings) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the projects come from a live shell snapshot.
vi.mock(import("~/state/entities"), async (original) => {
  const projects = [
    {
      id: "project-1",
      environmentId: "env",
      title: "demo",
      defaultModelSelection: null,
      repositoryIdentity: {
        canonicalKey: "github.com/acme/demo",
        locator: {
          source: "git-remote",
          remoteName: "origin",
          remoteUrl: "git@github.com:acme/demo.git",
        },
        provider: "github",
        displayName: "acme/demo",
        owner: "acme",
        name: "demo",
      },
    },
  ];
  return {
    ...(await original()),
    useProjects: (() => projects) as never,
    useEnvironmentThreadRefs: () => [],
    useAnyEnvironmentHiding: () => false,
    waitForThreadShell: world.threadShell,
  };
});
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- server capabilities come from a live connection.
vi.mock(import("~/state/presentation"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await original();
  const configs = new Map([
    [
      "env",
      {
        environment: {
          capabilities: { issueLinkedThreads: true, issueStartDevelopment: true },
        },
      },
    ],
  ]);
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      serverConfigsAtom: Atom.make(configs) as never,
    },
  };
});
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- providers come from a live config stream.
vi.mock(import("~/state/server"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const providers = Atom.make([
    {
      instanceId: "codex",
      driver: "codex",
      displayName: "Work account",
      enabled: true,
      installed: true,
      version: null,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [
        { slug: "original", name: "Original model", isCustom: false, capabilities: null },
        { slug: "second", name: "Second model", isCustom: false, capabilities: null },
      ],
      slashCommands: [],
      skills: [],
    },
  ]);
  return {
    ...(await original()),
    providersIgnoringCheckedAtAtom: (() => providers) as never,
  };
});
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- linked threads and the permission are RPC atoms over the wire.
vi.mock(import("~/state/issues"), async (original) => {
  const { Atom } = await import("effect/reactivity");
  const AsyncResult = await import("effect/reactivity/AsyncResult");
  const actual = await original();
  const allowed = Atom.make(true);
  const relations = Atom.make(() => AsyncResult.success({ threads: world.threads }));
  return {
    ...actual,
    issueEnvironment: {
      ...actual.issueEnvironment,
      linkedThreads: (() => relations) as never,
      startDevelopment: { permissionAtom: () => allowed } as never,
    },
  };
});

import { IssueDevelopmentContainer } from "./IssueDevelopmentContainer";
import { StartDevelopmentDialogContainer } from "./StartDevelopmentDialogContainer";

const instanceId = ProviderInstanceId.make("codex");
const detail = {
  tracker: IssueTrackerKind.make("github"),
  host: "github.com",
  scope: "acme/demo",
  key: "7",
  url: "https://github.com/acme/demo/issues/7",
  state: { category: "open" as const, name: "Open" },
};

async function renderIssue(threads: IssueLinkedThreadsResult["threads"], path = "/") {
  world.start.mockReset();
  world.navigate.mockClear();
  world.threads = [...threads];
  world.settings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    defaultModelSelection: { instanceId, model: "original" },
    providerInstances: {
      [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
    },
  };
  appAtomRegistry.reset();
  await using stack = new AsyncDisposableStack();
  stack.defer(() => appAtomRegistry.reset());
  stack.use(
    await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <IssueDevelopmentContainer
          environmentId={EnvironmentId.make("env")}
          reference={{ ...detail, projectId: ProjectId.make("project-1") }}
          detail={detail}
          surface="preview"
        />
        <StartDevelopmentDialogContainer />
      </RegistryContext.Provider>,
      { router: path },
    ),
  );
  const owned = stack.move();
  return { [Symbol.asyncDispose]: () => owned.disposeAsync() };
}

const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
const runningThread = {
  id: ThreadId.make("thread-running"),
  projectId: ProjectId.make("project-1"),
  title: "Fix it",
  archivedAt: null,
  settled: false,
  state: "running" as const,
};
const openedThread = (threadId: string) => ({
  to: "/$environmentId/$threadId",
  params: { environmentId: "env", threadId },
});

describe("IssueDevelopmentContainer", () => {
  it("#253/AC-1 AC-2 keeps the pick through a failed start, then opens the new thread", async () => {
    await using _screen = await renderIssue([]);
    const first = Promise.withResolvers<unknown>();
    world.start
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(
        AsyncResult.success({ threadId: "thread-new", projectId: "project-1", started: true }),
      );

    await button("Start development").click();
    await button(/Original model/).click();
    await page.getByRole("option", { name: /Second model/ }).click();
    await button("Start").click();
    await expect.element(button("Starting...")).toBeDisabled();

    await act(async () =>
      first.resolve(
        AsyncResult.failure(
          Cause.fail(
            new StartDevelopmentFailedError({
              ...detail,
              stage: "launch",
              reason: "failed",
              correlationId: "c-1",
            }),
          ),
        ),
      ),
    );
    await expect.element(page.getByText("The thread was not created. Code: c-1")).toBeVisible();
    await expect.element(button(/Second model/)).toBeVisible();

    await button("Try again").click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(world.start).toHaveBeenCalledTimes(2);
    expect(world.start).toHaveBeenLastCalledWith({
      environmentId: "env",
      input: {
        tracker: "github",
        host: "github.com",
        scope: "acme/demo",
        key: "7",
        modelSelection: { instanceId, model: "second" },
        creationSource: "web",
      },
    });
    expect(world.navigate).toHaveBeenCalledWith(openedThread("thread-new"));
  });

  it("#253/AC-1 opens the new thread only once this client lists it", async () => {
    await using _screen = await renderIssue([]);
    const listed = Promise.withResolvers<boolean>();
    world.threadShell.mockReturnValueOnce(listed.promise);
    world.start.mockResolvedValueOnce(
      AsyncResult.success({ threadId: "thread-new", projectId: "project-1", started: true }),
    );

    await button("Start development").click();
    await button("Start").click();

    await expect
      .poll(() => world.threadShell.mock.calls)
      .toEqual([[{ environmentId: "env", threadId: "thread-new" }]]);
    expect(world.navigate).not.toHaveBeenCalled();
    await expect.element(button("Starting...")).toBeDisabled();

    await act(async () => listed.resolve(true));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(world.navigate).toHaveBeenCalledWith(openedThread("thread-new"));
  });

  it("#253/AC-1 stays on the issue and says so when this client never lists the thread", async () => {
    await using _screen = await renderIssue([]);
    using toast = vi.spyOn(toastManager, "add");
    world.threadShell.mockResolvedValueOnce(false);
    world.start.mockResolvedValueOnce(
      AsyncResult.success({ threadId: "thread-new", projectId: "project-1", started: true }),
    );

    await button("Start development").click();
    await button("Start").click();

    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(toast).toHaveBeenCalledExactlyOnceWith({
      type: "info",
      title: "The thread started, but it has not reached this client yet.",
    });
    expect(world.navigate).not.toHaveBeenCalled();
  });

  it("#253/AC-4 #628/AC-2 opens the active session from another thread and starts nothing", async () => {
    await using _screen = await renderIssue([runningThread], "/env/thread-other");
    await expect.element(button("Start development")).not.toBeInTheDocument();
    await button("Open thread").click();
    expect(world.navigate).toHaveBeenCalledWith(openedThread("thread-running"));
    expect(world.start).not.toHaveBeenCalled();
  });

  it("#628/AC-1 says the thread is already open instead of navigating to it", async () => {
    await using _screen = await renderIssue([runningThread], "/env/thread-running");
    using toast = vi.spyOn(toastManager, "add");

    await button("Open thread").click();

    expect(toast).toHaveBeenCalledExactlyOnceWith({
      type: "info",
      title: "This thread is already open beside the panel.",
    });
    expect(world.navigate).not.toHaveBeenCalled();
  });
});
