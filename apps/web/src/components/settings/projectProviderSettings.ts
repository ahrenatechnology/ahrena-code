import type { EnvironmentId, ProjectProviderPolicy, ServerSettings } from "@t3tools/contracts";
import { msg } from "gt-react";
import { m } from "../../i18n/messages";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { isConnectedWithConfig, type planScopedSettingsPatch } from "./scopedSettings";
import type { ResolvedSettingsScope } from "./settingsScope";

type Environments = Parameters<typeof planScopedSettingsPatch>[1];
export type ProjectPolicyChange = (
  policy: ProjectProviderPolicy,
  settings: ServerSettings,
) => ProjectProviderPolicy;

export function planProjectProviderSettings(
  scope: ResolvedSettingsScope,
  environments: Environments,
  member: SidebarProjectGroupMember,
  change: ProjectPolicyChange,
): ReturnType<typeof planScopedSettingsPatch> {
  const environment = environments.find((entry) => entry.environmentId === member.environmentId);
  const selected =
    (scope.kind === "project" || scope.kind === "checkout") &&
    scope.members.some(
      (entry) => entry.environmentId === member.environmentId && entry.id === member.id,
    );
  const settings = environment?.serverConfig?.settings;
  if (!selected || !environment || !isConnectedWithConfig(environment) || !settings) {
    return {
      clientPatch: {},
      hasClientWrite: false,
      serverWrites: [],
      unavailableReason: m(msg("Select a connected project before saving its accounts.")),
    };
  }
  const previous = settings.projectProviderPolicies[member.id];
  const policy = change(
    previous ?? {
      environmentId: member.environmentId,
      projectId: member.id,
      revision: 0,
      enabled: false,
      targets: [],
      triggers: [],
      maxSwitches: 2,
      billingMode: "subscription_only",
    },
    settings,
  );
  return {
    clientPatch: {},
    hasClientWrite: false,
    unavailableReason: null,
    serverWrites: [
      {
        environmentId: member.environmentId,
        label: environment.label,
        serverVersion: environment.serverConfig?.environment?.serverVersion,
        previous: settings,
        patch: {
          projectProviderPolicies: {
            [member.id]: {
              ...policy,
              environmentId: member.environmentId,
              projectId: member.id,
              revision: (previous?.revision ?? 0) + 1,
            },
          },
        },
      },
    ],
  };
}

export function planProjectProviderGate(
  environments: Environments,
  environmentId: EnvironmentId,
  enabled: boolean,
): ReturnType<typeof planScopedSettingsPatch> {
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const settings = environment?.serverConfig?.settings;
  return {
    clientPatch: {},
    hasClientWrite: false,
    unavailableReason:
      !environment || !settings || !isConnectedWithConfig(environment)
        ? m(msg("Connect this environment before changing Labs."))
        : null,
    serverWrites:
      environment && settings && isConnectedWithConfig(environment)
        ? [
            {
              environmentId,
              label: environment.label,
              serverVersion: environment.serverConfig?.environment?.serverVersion,
              previous: settings,
              patch: { projectProviderRecoveryEnabled: enabled },
            },
          ]
        : [],
  };
}
