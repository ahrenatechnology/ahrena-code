import "~/index.css";
import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({ projection: null as unknown, shells: [] as unknown[] }));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the panel reads the live environment store; the test only needs one thread's family.
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() => new Map([["local", {}]])) as never,
  useQuietThreadProjection: (() => ({ projection: state.projection })) as never,
  useQuietThreadShell: (() => null) as never,
  useDescendantSubagentShells: (() => state.shells) as never,
  useHiddenThreadKeys: (() => new Set()) as never,
  useProjects: (() => []) as never,
  useReopenedRemoteTasks: (() => new Set()) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- providers come from the environment catalog; the test has no environment.
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentProvidersIgnoringCheckedAt: () => new Map(),
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the operate scope comes from a live session; the row actions only need it granted.
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- mounting the thread family opens a connection, and the route view pulls in the whole app.
vi.mock(import("../ThreadRouteView"), () => ({ useOpenThreadFamily: () => {} }));

import { render, type Screen } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { ThreadSubagentsPanel } from "./ThreadSubagentsPanel";

const environmentId = EnvironmentId.make("local");
const ATHENA = "ahrena-engineering-development:athena";

interface Child {
  readonly id: string;
  readonly title: string;
  readonly agent?: string;
  /** Runs in a linked environment, so it has no child thread here. */
  readonly remote?: boolean;
}

/** Renders the panel of a thread with one running app-owned child per entry. */
function renderPanel(children: ReadonlyArray<Child>) {
  const projection = makeThreadProjectionFixture();
  const at = projection.thread.updatedAt;
  state.shells = children
    .filter((child) => child.remote !== true)
    .map((child) => ({
      ...projection.thread,
      id: ThreadId.make(child.id),
      title: child.title,
      agentSelection: child.agent === undefined ? undefined : { id: child.agent },
      lineage: {
        rootThreadId: projection.thread.id,
        parentThreadId: projection.thread.id,
        relationshipToParent: "subagent",
      },
    }));
  state.projection = {
    ...projection,
    subagents: children.map((child) => ({
      id: NodeId.make(`task-${child.id}`),
      threadId: projection.thread.id,
      runId: null,
      parentNodeId: NodeId.make("parent"),
      origin: "app_owned",
      createdBy: "agent",
      driver: "codex",
      providerInstanceId: projection.thread.providerInstanceId,
      providerThreadId: null,
      childThreadId: child.remote === true ? null : ThreadId.make(child.id),
      ...(child.remote === true
        ? {
            remoteChild: {
              environmentId: EnvironmentId.make("linked"),
              threadId: ThreadId.make(child.id),
              label: "mac-studio",
            },
          }
        : {}),
      nativeTaskRef: null,
      prompt: child.title,
      title: child.title,
      model: null,
      status: "running",
      result: null,
      startedAt: at,
      completedAt: null,
      updatedAt: at,
    })),
  };
  return render(
    <ThreadSubagentsPanel threadRef={{ environmentId, threadId: projection.thread.id }} />,
  );
}

function row(screen: Screen, id: string) {
  const element = screen.container.querySelector<HTMLElement>(`[data-subagent-panel-row="${id}"]`);
  expect(element).not.toBeNull();
  return page.elementLocator(element!);
}

const portrait = (element: Element) => element.querySelector("img")?.getAttribute("src") ?? null;

it("names Athena on line one with her portrait and strips her prefix from the title (#1079/AC-1)", async () => {
  await using screen = await renderPanel([
    { id: "athena", title: "Athena: Link the AWS account", agent: ATHENA },
  ]);
  await expect.element(screen.getByRole("list", { name: "Subagents" })).toBeVisible();
  const athena = row(screen, "athena");

  const name = athena.getByText("Athena", { exact: true });
  await expect.element(name).toBeVisible();
  const title = athena.getByText("Link the AWS account", { exact: true });
  await expect.element(title).toBeVisible();
  expect(athena.getByText("Athena: Link the AWS account", { exact: true }).all()).toHaveLength(0);
  expect(name.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    title.element().getBoundingClientRect().top + 1,
  );

  // The portrait replaces the provider avatar: the row's trigger draws no provider icon.
  expect(portrait(athena.element())).toMatch(/agents\/cartoon\/athena\.jpg$/);
  const trigger = name.element().closest("button")!;
  expect(trigger.querySelector("svg")).toBeNull();
});

it("leaves an unresolved row unchanged and names a resolved agent over another prefix (#1079/AC-2)", async () => {
  await using screen = await renderPanel([
    { id: "plain", title: "Fix: the login redirect" },
    { id: "athena", title: "Apollo: Link the AWS account", agent: ATHENA },
  ]);
  await expect.element(screen.getByRole("list", { name: "Subagents" })).toBeVisible();

  const plain = row(screen, "plain");
  await expect.element(plain.getByText("Fix: the login redirect", { exact: true })).toBeVisible();
  expect(portrait(plain.element())).toBeNull();
  for (const agent of ["Athena", "Apollo", "Fix"]) {
    expect(plain.getByText(agent, { exact: true }).all()).toHaveLength(0);
  }

  const athena = row(screen, "athena");
  await expect.element(athena.getByText("Athena", { exact: true })).toBeVisible();
  await expect
    .element(athena.getByText("Apollo: Link the AWS account", { exact: true }))
    .toBeVisible();
  expect(portrait(athena.element())).toMatch(/agents\/cartoon\/athena\.jpg$/);
});

it("names the agent on a remote child row and keeps its machine badge (#1079/AC-1)", async () => {
  await using screen = await renderPanel([
    { id: "remote-athena", title: "Athena: Link the AWS account", remote: true },
  ]);
  await expect.element(screen.getByRole("list", { name: "Subagents" })).toBeVisible();
  const athena = row(screen, "remote:linked:remote-athena");

  await expect.element(athena.getByText("Athena", { exact: true })).toBeVisible();
  await expect.element(athena.getByText("Link the AWS account", { exact: true })).toBeVisible();
  await expect.element(athena.getByText("on mac-studio", { exact: true })).toBeVisible();
  expect(athena.getByText("Athena: Link the AWS account", { exact: true }).all()).toHaveLength(0);
  expect(portrait(athena.element())).toMatch(/agents\/cartoon\/athena\.jpg$/);
});
