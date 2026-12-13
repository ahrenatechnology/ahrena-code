import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ProviderDriverKind,
  type ProjectProviderPolicy,
  type ServerSettings,
} from "@t3tools/contracts";
import type { ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import "~/index.css";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import type { planProjectProviderSettings } from "./projectProviderSettings";
import { resolveSettingsScope } from "./settingsScope";

type Environments = Parameters<typeof planProjectProviderSettings>[1];
type Plan = (environments: Environments) => ReturnType<typeof planProjectProviderSettings>;

const mocks = vi.hoisted(() => ({
  scope: {} as Record<string, unknown>,
  providers: new Map<string, unknown>(),
  deniedWrite: new Set<string>(),
  deniedOperate: new Set<string>(),
  run: vi.fn<(environments: Environments, plan: Plan) => void>(),
}));

vi.mock(import("./SettingsScopeContext"), () => ({
  useSettingsScope: (() => mocks.scope) as never,
}));
vi.mock(import("./useScopedSettings"), () => ({
  useRunScopedPlan: () => mocks.run,
}));
vi.mock(import("../../state/environments"), () => ({
  useEnvironmentProviders: (() => mocks.providers) as never,
}));
vi.mock(import("../../state/session"), () => ({
  useEnvironmentScope: ((environmentId: string) =>
    !mocks.deniedOperate.has(environmentId)) as never,
}));
vi.mock(import("../../state/server"), async () => {
  const { Atom } = await import("effect/reactivity");
  const granted = Atom.make(true);
  const denied = Atom.make(false);
  return {
    serverEnvironment: {
      updateSettings: {
        permissionAtom: (environmentId: string) =>
          mocks.deniedWrite.has(environmentId) ? denied : granted,
      },
    } as never,
  };
});
// Keep the real controls and component authorization hooks without mounting unrelated Settings chrome.
vi.mock(import("./settingsLayout"), () => ({
  SettingsSection: ({
    title,
    description,
    children,
  }: {
    title: ReactNode;
    description?: ReactNode;
    children?: ReactNode;
  }) => (
    <section>
      <h2>{title}</h2>
      <p>{description}</p>
      {children}
    </section>
  ),
  SettingsRow: ({
    title,
    description,
    control,
    children,
  }: {
    title: ReactNode;
    description?: ReactNode;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div>
      <span>{title}</span>
      <p>{description}</p>
      {control}
      {children}
    </div>
  ),
}));

import { ProjectProviderWireframe, ProjectProviderLabsGate } from "./ProjectProviderWireframe";

function setup() {
  mocks.run.mockReset();
  mocks.deniedWrite = new Set();
  mocks.deniedOperate = new Set();
  mocks.providers = new Map();
  const projectId = ProjectId.make("same-project-id");
  const makeEnvironment = (id: string, name: string) => {
    const environmentId = EnvironmentId.make(id);
    const instanceId = ProviderInstanceId.make(`${id}-account`);
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: {
          driver: ProviderDriverKind.make("codex"),
          displayName: name,
          enabled: false,
          config: {},
        },
      },
    };
    mocks.providers.set(environmentId, [
      { instanceId, models: [{ slug: `${id}-catalog-model`, isDefault: true }] },
    ]);
    return {
      environmentId,
      label: id,
      connection: { phase: "connected" as const },
      serverConfig: { settings },
    };
  };
  const environments = [
    makeEnvironment("laptop", "Local account"),
    makeEnvironment("server", "Remote account"),
  ];
  const members: SidebarProjectGroupMember[] = environments.map(({ environmentId, label }) => ({
    id: projectId,
    environmentId,
    title: label === "laptop" ? "Local checkout" : "Remote checkout",
    workspaceRoot: `/${label}/repo`,
    physicalProjectKey: `${label}:/repo`,
    environmentLabel: label,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  }));
  const setScope = (selected: SidebarProjectGroupMember[]) => {
    const group = {
      ...members[0]!,
      projectKey: "group",
      displayName: "Grouped project",
      memberProjects: selected,
      memberProjectRefs: selected.map((member) => ({
        environmentId: member.environmentId,
        projectId: member.id,
      })),
      groupedProjectCount: selected.length,
      environmentPresence: "mixed" as const,
      allRemoteMembersAreDesktopLocal: false,
      allRemoteMembersAreWsl: false,
      remoteEnvironmentLabels: ["server"],
      pinned: false,
      archived: false,
    };
    mocks.scope = {
      scope: resolveSettingsScope({ project: group.projectKey }, [group], environments),
      environments,
      targets: selected.map((member) => ({
        environmentId: member.environmentId,
        projectId: member.id,
        settings: environments.find(
          (environment) => environment.environmentId === member.environmentId,
        )!.serverConfig.settings,
      })),
    };
  };
  setScope(members);
  return { environments, members, setScope, projectId };
}

it("keeps a queued account selection on its original environment when the visible scope changes", async () => {
  const { environments, members, setScope, projectId } = setup();
  await using screen = await render(<ProjectProviderWireframe />);
  await userEvent.click(
    page.getByRole("switch", { name: "Allow Local account for Local checkout", exact: true }),
  );
  const queued = mocks.run.mock.calls[0]!;
  setScope([members[1]!]);
  await screen.rerender(<ProjectProviderWireframe />);
  const plan = queued[1](queued[0]);
  expect(plan.serverWrites).toHaveLength(1);
  expect(plan.serverWrites[0]?.environmentId).toBe(environments[0]!.environmentId);
  expect(plan.serverWrites[0]?.patch.projectProviderPolicies?.[projectId]?.targets).toEqual([
    { instanceId: "laptop-account", model: "laptop-catalog-model" },
  ]);
  expect(plan.serverWrites[0]?.patch.projectProviderRecoveryEnabled).toBeUndefined();
  await expect
    .element(
      page.getByRole("switch", { name: "Allow Remote account for Remote checkout", exact: true }),
    )
    .not.toBeChecked();
  await expect
    .element(page.getByRole("button", { name: "Ahrena", exact: true }))
    .not.toBeInTheDocument();
});

it.each(["settings:write", "orchestration:operate"] as const)(
  "prevents edits without %s or while disconnected",
  async (deniedScope) => {
    const { environments, members, setScope } = setup();
    (deniedScope === "settings:write" ? mocks.deniedWrite : mocks.deniedOperate).add(
      environments[0]!.environmentId,
    );
    mocks.scope = {
      ...mocks.scope,
      environments: [environments[0], { ...environments[1], connection: { phase: "offline" } }],
    };
    await using screen = await render(
      <>
        <ProjectProviderWireframe />
        <ProjectProviderLabsGate />
      </>,
    );
    await expect
      .element(
        page.getByRole("switch", { name: "Allow Local account for Local checkout", exact: true }),
      )
      .toBeDisabled();
    await expect
      .element(
        page.getByRole("switch", { name: "Allow Remote account for Remote checkout", exact: true }),
      )
      .toBeDisabled();
    await expect
      .element(
        page.getByRole("switch", { name: "Project account policies on laptop", exact: true }),
      )
      .toBeDisabled();
    await expect
      .element(page.getByText("Environment disconnected. No changes will be saved here."))
      .toBeVisible();
    expect(mocks.run).not.toHaveBeenCalled();
    // A later scope selection does not retain the other destination's permission state or account.
    setScope([members[1]!]);
    await screen.rerender(<ProjectProviderWireframe />);
    await expect
      .element(
        page.getByRole("switch", { name: "Allow Remote account for Remote checkout", exact: true }),
      )
      .toBeEnabled();
  },
);

it("retains removed accounts visibly and changes priority only for the selected destination", async () => {
  const { environments, members, setScope, projectId } = setup();
  const removed = ProviderInstanceId.make("removed-account");
  const policy: ProjectProviderPolicy = {
    environmentId: environments[0]!.environmentId,
    projectId,
    revision: 2,
    enabled: true,
    targets: [
      { instanceId: removed, model: "old-catalog-model" },
      { instanceId: ProviderInstanceId.make("laptop-account"), model: "laptop-catalog-model" },
    ],
    triggers: [],
    maxSwitches: 2,
    billingMode: "subscription_only",
  };
  environments[0]!.serverConfig.settings = {
    ...environments[0]!.serverConfig.settings,
    projectProviderPolicies: { [projectId]: policy },
  };
  setScope(members);
  await using _screen = await render(<ProjectProviderWireframe />);
  await expect
    .element(page.getByText(/removed-account.*old-catalog-model.*Unavailable account/))
    .toBeVisible();
  await expect
    .element(
      page.getByRole("switch", { name: "Allow Local account for Local checkout", exact: true }),
    )
    .toBeChecked();
  await expect
    .element(
      page.getByRole("switch", { name: "Allow Remote account for Remote checkout", exact: true }),
    )
    .not.toBeChecked();
  await userEvent.click(
    page.getByRole("button", { name: "Prioritize Local account for Local checkout", exact: true }),
  );
  const [destinations, planner] = mocks.run.mock.calls[0]!;
  const plan = planner(destinations);
  expect(plan.serverWrites.map((write) => write.environmentId)).toEqual([
    environments[0]!.environmentId,
  ]);
  expect(
    plan.serverWrites[0]?.patch.projectProviderPolicies?.[projectId]?.targets.map(
      (target) => target.instanceId,
    ),
  ).toEqual(["laptop-account", "removed-account"]);
});

it("requires separate project consent for recovery and portable history", async () => {
  const { projectId } = setup();
  await using _screen = await render(<ProjectProviderWireframe />);
  const recovery = page.getByRole("switch", {
    name: "Recover temporary failures for Local checkout",
    exact: true,
  });
  const history = page.getByRole("switch", {
    name: "Allow portable recovery history for Local checkout",
    exact: true,
  });
  await expect.element(recovery).not.toBeChecked();
  await expect.element(history).not.toBeChecked();
  await userEvent.click(recovery);
  const recoveryWrite = mocks.run.mock.calls[0]!;
  const recoveryPlan = recoveryWrite[1](recoveryWrite[0]);
  expect(
    recoveryPlan.serverWrites[0]?.patch.projectProviderPolicies?.[projectId]?.triggers,
  ).toEqual(["transient_failure"]);
  expect(
    recoveryPlan.serverWrites[0]?.patch.projectProviderPolicies?.[projectId]?.allowPortableHistory,
  ).not.toBe(true);
  expect(recoveryPlan.serverWrites[0]?.patch.projectProviderRecoveryEnabled).toBeUndefined();
  await userEvent.click(history);
  const historyWrite = mocks.run.mock.calls[1]!;
  const historyPlan = historyWrite[1](historyWrite[0]);
  expect(
    historyPlan.serverWrites[0]?.patch.projectProviderPolicies?.[projectId]?.allowPortableHistory,
  ).toBe(true);
  expect(historyPlan.serverWrites[0]?.patch.projectProviderPolicies?.[projectId]?.triggers).toEqual(
    [],
  );
  expect(historyPlan.serverWrites).toHaveLength(1);
});

it("keeps only the environment gate in Labs and account controls in Projects", async () => {
  setup();
  await using screen = await render(<ProjectProviderLabsGate />);
  await expect
    .element(page.getByRole("switch", { name: "Project account policies on laptop", exact: true }))
    .toBeVisible();
  await expect
    .element(
      page.getByRole("switch", { name: "Allow Local account for Local checkout", exact: true }),
    )
    .not.toBeInTheDocument();
  await screen.rerender(<ProjectProviderWireframe />);
  await expect
    .element(
      page.getByRole("switch", { name: "Allow Local account for Local checkout", exact: true }),
    )
    .toBeVisible();
  await expect
    .element(page.getByRole("switch", { name: "Project account policies on laptop", exact: true }))
    .not.toBeInTheDocument();
});

it("changes only the selected recovery pair, without changing the new-thread default", async () => {
  const { environments, members, projectId, setScope } = setup();
  const environment = environments[0]!;
  const instanceId = ProviderInstanceId.make("laptop-account");
  environment.serverConfig.settings = {
    ...environment.serverConfig.settings,
    projectProviderPolicies: {
      [projectId]: {
        environmentId: environment.environmentId,
        projectId,
        revision: 1,
        enabled: true,
        targets: [{ instanceId, model: "first" }],
        triggers: [],
        maxSwitches: 2,
        billingMode: "subscription_only",
      },
    },
  };
  mocks.providers.set(environment.environmentId, [
    {
      instanceId,
      models: [
        { slug: "first", name: "First" },
        { slug: "second", name: "Second" },
      ],
    },
  ]);
  setScope([members[0]!]);
  await using _screen = await render(<ProjectProviderWireframe />);
  await userEvent.click(page.getByRole("combobox", { name: "Recovery model for Local account" }));
  await userEvent.click(page.getByRole("option", { name: "Second", exact: true }));
  const queued = mocks.run.mock.calls[0]!;
  const plan = queued[1](queued[0]);
  expect(plan.serverWrites[0]?.patch.projectProviderPolicies?.[projectId]?.targets).toEqual([
    { instanceId, model: "second", options: [] },
  ]);
  expect(plan.serverWrites[0]?.patch.defaultModelSelection).toBeUndefined();
  expect(plan.serverWrites[0]?.environmentId).toBe(environment.environmentId);
});
