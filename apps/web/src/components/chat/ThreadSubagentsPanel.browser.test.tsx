/* oxlint-disable t3code/no-mock-soup-in-tests -- the panel reads the live thread and environment stores; these stand in for them so the row renders from one projection. */
import "~/index.css";
import { EnvironmentId, NodeId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  remoteShell: null as unknown,
}));

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: null, isPending: false, error: null })) as never,
}));
vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => false) as never,
}));
// The panel renders only once the environment has a config; the rest is what it reads of the thread.
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useServerConfigs: (() => new Map([["local", {}]])) as never,
  useQuietThreadProjection: (() => ({ projection: state.projection })) as never,
  useQuietThreadShell: ((ref: { environmentId: string } | null) =>
    ref?.environmentId === "linked" ? state.remoteShell : null) as never,
  useDescendantSubagentShells: (() => []) as never,
  useHiddenThreadKeys: (() => new Set()) as never,
  useProjects: (() => []) as never,
  useReopenedRemoteTasks: (() => new Set()) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: (() => null) as never,
  useEnvironmentProvidersIgnoringCheckedAt: (() => new Map()) as never,
}));
vi.mock(import("../../state/linkedThreadView"), async (original) => ({
  ...(await original()),
  useLinkedThreadOpener: (() => null) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => true) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => async () => undefined) as never,
}));
vi.mock(import("../ThreadRouteView"), () => ({ useOpenThreadFamily: (() => undefined) as never }));

import { render } from "../../../test/render";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { ThreadSubagentsPanel } from "./ThreadSubagentsPanel";

const environmentId = EnvironmentId.make("local");

function delegated(placement: Record<string, unknown>) {
  const projection = makeThreadProjectionFixture();
  state.projection = {
    ...projection,
    subagents: [
      {
        id: NodeId.make("agent"),
        threadId: projection.thread.id,
        runId: null,
        parentNodeId: NodeId.make("parent"),
        origin: "app_owned",
        createdBy: "agent",
        driver: "codex",
        providerInstanceId: projection.thread.providerInstanceId,
        providerThreadId: null,
        childThreadId: ThreadId.make("child"),
        nativeTaskRef: null,
        prompt: "Review the change",
        title: "Heavy review",
        model: null,
        status: "running",
        result: null,
        startedAt: projection.thread.updatedAt,
        completedAt: null,
        updatedAt: projection.thread.updatedAt,
        ...placement,
      },
    ],
  };
  return projection.thread.id;
}

const panel = (threadId: ThreadId) =>
  render(<ThreadSubagentsPanel threadRef={{ environmentId, threadId }} />, { locale: "pt-BR" });

it("reads a delegated task waiting for a slot as queued with its position (#612/AC-1)", async () => {
  await using screen = await panel(delegated({ slotQueuePosition: 2 }));
  await expect
    .element(
      screen.getByText("Na fila: aguardando vaga nesta máquina (posição 2)", { exact: true }),
    )
    .toBeVisible();
});

it("reads a task queued on a linked machine as waiting, without a position (#612/AC-1)", async () => {
  state.remoteShell = {
    title: "Heavy review",
    source: { status: "queued", activityRunStatus: null, latestRunId: null },
  };
  const threadId = delegated({
    childThreadId: null,
    remoteChild: {
      environmentId: EnvironmentId.make("linked"),
      threadId: ThreadId.make("remote-child"),
      label: "Linked machine",
    },
  });
  await using screen = await panel(threadId);
  await expect
    .element(screen.getByText("Na fila: aguardando vaga nesta máquina", { exact: true }))
    .toBeVisible();
});
