import "~/index.css";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  projection: null as unknown,
  shells: [] as unknown[],
  providers: new Map<string, unknown>(),
}));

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
  useEnvironmentProvidersIgnoringCheckedAt: (() => state.providers) as never,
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
  /** The provider instance it runs on; without one it keeps the fixture's, which is not listed. */
  readonly provider?: ServerProvider;
}

function provider(
  instanceId: string,
  driver: string,
  displayName: string,
  model: { readonly slug: string; readonly name: string },
  accentColor?: string,
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make(driver),
    displayName,
    ...(accentColor === undefined ? {} : { accentColor }),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ ...model, isCustom: false, capabilities: {} }],
    slashCommands: [],
    skills: [],
  };
}

const AHRENA_ULTRA = provider(
  "claude-ultra",
  "claudeAgent",
  "Ahrena Ultra",
  { slug: "claude-opus-4-8", name: "Opus" },
  "#22c55e",
);
const CODEX = provider("codex", "codex", "Codex", { slug: "gpt-5.4", name: "GPT-5.4" });

/** Renders the panel of a thread with one running app-owned child per entry. */
function renderPanel(children: ReadonlyArray<Child>) {
  const projection = makeThreadProjectionFixture();
  const at = projection.thread.updatedAt;
  state.providers = new Map([
    [environmentId, [...new Set(children.flatMap((child) => child.provider ?? []))]],
  ]);
  const selectionOf = (child: Child) =>
    child.provider === undefined
      ? {}
      : {
          providerInstanceId: child.provider.instanceId,
          modelSelection: {
            instanceId: child.provider.instanceId,
            model: child.provider.models[0]!.slug,
          },
        };
  state.shells = children
    .filter((child) => child.remote !== true)
    .map((child) => ({
      ...projection.thread,
      ...selectionOf(child),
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
      driver: child.provider?.driver ?? "codex",
      providerInstanceId: child.provider?.instanceId ?? projection.thread.providerInstanceId,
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

/**
 * What the row draws on line three before the model name: in the text column (right of the title's
 * left edge, so never the row's avatar), level with the name and ending where it starts.
 */
function beforeModel(element: Element, title: string, model: string) {
  const leaves = Array.from(element.querySelectorAll<Element>("*"));
  const textLeaf = (text: string) =>
    leaves.find((leaf) => leaf.childElementCount === 0 && leaf.textContent === text)!;
  const column = textLeaf(title).getBoundingClientRect().left;
  const name = textLeaf(model).getBoundingClientRect();
  const found = leaves.filter((leaf) => {
    const box = leaf.getBoundingClientRect();
    const middle = (box.top + box.bottom) / 2;
    return (
      box.width > 0 &&
      box.left >= column - 1 &&
      box.right <= name.left + 1 &&
      middle >= name.top &&
      middle <= name.bottom
    );
  });
  return {
    mark: found.find((leaf) => leaf.tagName.toLowerCase() === "svg"),
    accent: found
      .find((leaf) => leaf.hasAttribute("data-provider-accent-color"))
      ?.getAttribute("data-provider-accent-color"),
    tab: found.find((leaf) => leaf.childElementCount === 0 && leaf.textContent !== ""),
  };
}

/** True when no ancestor that clips its overflow cuts into the element. */
function unclipped(element: Element) {
  const box = element.getBoundingClientRect();
  for (let parent = element.parentElement; parent !== null; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const clip = parent.getBoundingClientRect();
    if (box.left < clip.left || box.right > clip.right) return false;
    if (box.top < clip.top || box.bottom > clip.bottom) return false;
  }
  return true;
}

it("shows the accented provider's mark and acronym tab before the model name (#1079/AC-5)", async () => {
  await using screen = await renderPanel([
    { id: "athena", title: "Athena: Link the AWS account", agent: ATHENA, provider: AHRENA_ULTRA },
  ]);
  await expect.element(screen.getByRole("list", { name: "Subagents" })).toBeVisible();
  const athena = row(screen, "athena");
  await expect.element(athena.getByText("Opus", { exact: true })).toBeVisible();

  const card = beforeModel(athena.element(), "Link the AWS account", "Opus");
  expect(card.mark, "provider mark before the model name").toBeDefined();
  expect(card.accent).toBe("#22c55e");
  expect(card.tab?.textContent).toBe("AU");
  expect(unclipped(card.tab!), "acronym tab is not clipped").toBe(true);
});

it("shows the mark without a tab for a provider alone on its logo with no accent (#1079/AC-5)", async () => {
  await using screen = await renderPanel([
    { id: "athena", title: "Athena: Link the AWS account", agent: ATHENA, provider: CODEX },
  ]);
  await expect.element(screen.getByRole("list", { name: "Subagents" })).toBeVisible();
  const athena = row(screen, "athena");
  await expect.element(athena.getByText("GPT-5.4", { exact: true })).toBeVisible();

  const card = beforeModel(athena.element(), "Link the AWS account", "GPT-5.4");
  expect(card.mark, "provider mark before the model name").toBeDefined();
  expect(card.accent).toBeUndefined();
  expect(card.tab).toBeUndefined();
});

it("shows the model card on a row whose agent does not resolve (#1079/AC-5)", async () => {
  await using screen = await renderPanel([
    { id: "plain", title: "Fix: the login redirect", provider: AHRENA_ULTRA },
  ]);
  await expect.element(screen.getByRole("list", { name: "Subagents" })).toBeVisible();
  const plain = row(screen, "plain");
  await expect.element(plain.getByText("Opus", { exact: true })).toBeVisible();

  const card = beforeModel(plain.element(), "Fix: the login redirect", "Opus");
  expect(card.mark, "provider mark before the model name").toBeDefined();
  expect(card.accent).toBe("#22c55e");
  expect(card.tab?.textContent).toBe("AU");
  expect(unclipped(card.tab!), "acronym tab is not clipped").toBe(true);
});
