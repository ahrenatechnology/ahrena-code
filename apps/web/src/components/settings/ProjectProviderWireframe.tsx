import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, ProviderInstanceId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowUpIcon } from "lucide-react";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { useEnvironmentProviders } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import {
  planProjectProviderGate,
  planProjectProviderSettings,
  type ProjectPolicyChange,
} from "./projectProviderSettings";
import { useRunScopedPlan } from "./useScopedSettings";

function ProjectAccounts({ member }: { member: SidebarProjectGroupMember }) {
  const gt = useGT();
  const { scope, environments, targets } = useSettingsScope();
  const providers = useEnvironmentProviders().get(member.environmentId) ?? [];
  const run = useRunScopedPlan();
  const canWrite = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(member.environmentId),
  );
  const canOperate = useEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope);
  const environment = environments.find((entry) => entry.environmentId === member.environmentId);
  const settings = targets.find(
    (entry) => entry.environmentId === member.environmentId && entry.projectId === member.id,
  )?.settings;
  const policy = settings?.projectProviderPolicies[member.id];
  const connected = environment?.connection.phase === "connected" && settings !== undefined;
  const disabled = !connected || !canWrite || !canOperate;
  const update = (change: ProjectPolicyChange) =>
    run(environments, (current) => planProjectProviderSettings(scope, current, member, change));
  const accounts = Object.entries(settings?.providerInstances ?? {}).map(([id, config]) => {
    const instanceId = ProviderInstanceId.make(id);
    const models = providers.find((entry) => entry.instanceId === instanceId)?.models ?? [];
    return {
      instanceId,
      name: config.displayName ?? id,
      config,
      models,
      model: models.find((model) => model.isDefault)?.slug ?? models[0]?.slug,
    };
  });
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div>
        <h3 className="text-sm font-medium">
          {member.title} · {environment?.label ?? member.environmentId}
        </h3>
        <p className="break-all text-xs text-muted-foreground">{member.workspaceRoot}</p>
        <p className="text-xs text-muted-foreground">{gt`Each change below is saved only to this project on this environment.`}</p>
      </div>
      {!connected && (
        <p
          role="status"
          className="text-sm"
        >{gt`Environment disconnected. No changes will be saved here.`}</p>
      )}
      {connected && disabled && (
        <p
          role="status"
          className="text-sm"
        >{gt`This connection cannot change project account policies.`}</p>
      )}
      <SettingsRow
        title={gt`Restrict this project to selected accounts`}
        description={
          settings?.projectProviderRecoveryEnabled
            ? gt`The environment's Labs control is on.`
            : gt`Saved configuration only. Enable Labs separately on this environment to enforce it.`
        }
        control={
          <Switch
            checked={policy?.enabled === true}
            disabled={disabled}
            aria-label={gt`Restrict accounts for ${member.title}`}
            onCheckedChange={(enabled) => update((current) => ({ ...current, enabled }))}
          />
        }
      />
      <SettingsRow
        title={gt`Recover automatically from temporary provider failures`}
        description={gt`Only retries requests proven not to have been sent. Uses the saved account order, with at most two switches. Requires Labs, an enforced project policy and verified subscription-only billing.`}
        control={
          <Switch
            checked={policy?.triggers.includes("transient_failure") ?? false}
            disabled={disabled}
            aria-label={gt`Recover temporary failures for ${member.title}`}
            onCheckedChange={(enabled) =>
              update((current) => ({
                ...current,
                triggers: enabled
                  ? [
                      ...current.triggers.filter((trigger) => trigger !== "transient_failure"),
                      "transient_failure",
                    ]
                  : current.triggers.filter((trigger) => trigger !== "transient_failure"),
              }))
            }
          />
        }
      />
      <SettingsRow
        title={gt`Allow conversation history to reach the next selected account`}
        description={gt`Explicit consent for recovery to carry prior conversation history to another account allowed for this project. Uses the existing local handoff; does not summarize with a model. Context-limit reduction still needs a separate builder request.`}
        control={
          <Switch
            checked={policy?.allowPortableHistory === true}
            disabled={disabled}
            aria-label={gt`Allow portable recovery history for ${member.title}`}
            onCheckedChange={(allowPortableHistory) =>
              update((current) => ({ ...current, allowPortableHistory }))
            }
          />
        }
      />
      <p className="text-xs text-muted-foreground">{gt`Accounts belong to this environment. Selecting a disabled account does not enable it or sign in.`}</p>
      <div className="max-h-64 overflow-y-auto pr-2">
        {accounts.map((account) => {
          const selected =
            policy?.targets.some((entry) => entry.instanceId === account.instanceId) ?? false;
          return (
            <SettingsRow
              key={account.instanceId}
              title={account.name}
              description={
                !account.model
                  ? gt`Model catalog unavailable. Load this environment’s provider catalog before selecting the account.`
                  : account.config.enabled === false
                    ? gt`Disabled provider`
                    : gt`Configured provider`
              }
              control={
                <Switch
                  checked={selected}
                  disabled={
                    disabled ||
                    (!selected && (!account.model || (policy?.targets.length ?? 0) >= 16))
                  }
                  aria-label={gt`Allow ${account.name} for ${member.title}`}
                  onCheckedChange={(checked) =>
                    update((current, latest) => ({
                      ...current,
                      targets: checked
                        ? current.targets.some(
                            (entry) => entry.instanceId === account.instanceId,
                          ) ||
                          !latest.providerInstances[account.instanceId] ||
                          !account.model
                          ? current.targets
                          : [
                              ...current.targets,
                              { instanceId: account.instanceId, model: account.model },
                            ]
                        : current.targets.filter(
                            (entry) => entry.instanceId !== account.instanceId,
                          ),
                    }))
                  }
                />
              }
            />
          );
        })}
      </div>
      {accounts.length === 0 && (
        <p className="text-sm">{gt`No provider instances are configured on this environment.`}</p>
      )}
      <h4 className="text-sm font-medium">{gt`Recovery account and model priority`}</h4>
      <ol className="space-y-2">
        {policy?.targets.map((target, index) => {
          const account = accounts.find((entry) => entry.instanceId === target.instanceId);
          const name = account?.name ?? target.instanceId;
          return (
            <li key={target.instanceId} className="flex items-center justify-between gap-3">
              <span className="text-sm">
                {index + 1}. {name} · {target.model}
                {!account && ` · ${gt`Unavailable account`}`}
              </span>
              <div className="flex gap-2">
                <Select
                  value={target.model}
                  onValueChange={(model) => {
                    if (!model || !account?.models.some((candidate) => candidate.slug === model))
                      return;
                    update((current) => ({
                      ...current,
                      targets: current.targets.map((entry) =>
                        entry.instanceId === target.instanceId
                          ? { ...entry, model, options: [] }
                          : entry,
                      ),
                    }));
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    disabled={disabled || !account?.models.length}
                    aria-label={gt`Recovery model for ${name}`}
                  >
                    <SelectValue>{target.model}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {account?.models.map((model) => (
                      <SelectItem key={model.slug} value={model.slug}>
                        {model.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={disabled || index === 0}
                  aria-label={gt`Prioritize ${name} for ${member.title}`}
                  onClick={() =>
                    update((current) => ({
                      ...current,
                      targets: [
                        ...current.targets.filter(
                          (entry) => entry.instanceId === target.instanceId,
                        ),
                        ...current.targets.filter(
                          (entry) => entry.instanceId !== target.instanceId,
                        ),
                      ],
                    }))
                  }
                >
                  <ArrowUpIcon aria-hidden />
                  <T>Prioritize</T>
                </Button>
                {!account && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={disabled}
                    onClick={() =>
                      update((current) => ({
                        ...current,
                        targets: current.targets.filter(
                          (entry) => entry.instanceId !== target.instanceId,
                        ),
                      }))
                    }
                  >
                    <T>Remove</T>
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {!policy?.targets.length && (
        <p className="text-sm text-muted-foreground">{gt`No accounts selected. An enforced policy blocks this project's provider calls until you select an account.`}</p>
      )}
    </div>
  );
}

function EnvironmentGate({
  environmentId,
}: {
  environmentId: SidebarProjectGroupMember["environmentId"];
}) {
  const gt = useGT();
  const { environments, targets } = useSettingsScope();
  const run = useRunScopedPlan();
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const settings = targets.find((entry) => entry.environmentId === environmentId)?.settings;
  const canWrite = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const label = environment?.label ?? environmentId;
  return (
    <SettingsRow
      title={gt`Labs · ${label}`}
      description={gt`Applies to all saved project account policies on this environment. Turning it off preserves accounts and priorities.`}
      control={
        <Switch
          checked={settings?.projectProviderRecoveryEnabled ?? false}
          disabled={
            environment?.connection.phase !== "connected" || !settings || !canWrite || !canOperate
          }
          aria-label={gt`Project account policies on ${label}`}
          onCheckedChange={(enabled) =>
            run(environments, (current) => planProjectProviderGate(current, environmentId, enabled))
          }
        />
      }
    />
  );
}

export function ProjectProviderWireframe() {
  const gt = useGT();
  const { scope } = useSettingsScope();
  const members = scope.kind === "project" || scope.kind === "checkout" ? scope.members : [];
  return (
    <SettingsSection
      id="project-provider-wireframe"
      title={gt`Project accounts`}
      description={gt`Proposal for review. Uses the project and environment scope selected above; changes are saved to the listed destinations.`}
    >
      <p className="px-4 py-3 text-sm text-muted-foreground">{gt`Recovery is off until explicitly enabled below. Only personal first-party Claude subscriptions with usage credits verified off can currently qualify. Other providers remain unavailable as recovery destinations until billing safety is verifiable. No API fallback, extra credits or agent changes are authorized.`}</p>
      {members.length === 0 ? (
        <p className="px-4 pb-3 text-sm">{gt`Select a project or checkout in the existing scope selector above to configure its accounts.`}</p>
      ) : (
        <>
          <p className="px-4 pb-3 text-sm">{gt`Each destination is shown separately. Accounts and priorities may differ across environments; no changes are copied between them.`}</p>
          <div className="space-y-4">
            {members.map((member) => (
              <ProjectAccounts key={`${member.environmentId}:${member.id}`} member={member} />
            ))}
          </div>
        </>
      )}
    </SettingsSection>
  );
}

export function ProjectProviderLabsGate() {
  const gt = useGT();
  const { scope } = useSettingsScope();
  return (
    <SettingsSection title={gt`Project accounts`}>
      {scope.environmentIds.map((environmentId) => (
        <EnvironmentGate key={environmentId} environmentId={environmentId} />
      ))}
    </SettingsSection>
  );
}
