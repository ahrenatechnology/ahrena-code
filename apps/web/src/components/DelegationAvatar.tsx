import type { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import type { ReactElement } from "react";

import { cn } from "../lib/utils";
import { AgentAvatar } from "./AgentAvatar";
import { delegationAvatarName } from "./agentAvatar.logic";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";

/**
 * Who did a delegated piece of work: the agent the delegation names, else Ahrena Auto, in the
 * environment's style. The provider it ran on keeps only its account tab, over the avatar.
 */
export function DelegationAvatar(props: {
  environmentId: EnvironmentId;
  /** What the delegation carries, in order: an agent selection id, a subagent type, a name. */
  agent: ReadonlyArray<string | null | undefined>;
  provider?:
    | {
        readonly driverKind: ProviderDriverKind;
        readonly displayName: string;
        readonly accentColor?: string | undefined;
        readonly acpRegistryAgentId?: string | undefined;
        readonly acpRegistryIconUrl?: string | undefined;
      }
    | undefined;
  showBadge?: boolean | undefined;
  badgeText?: string | undefined;
  className?: string | undefined;
}): ReactElement {
  const avatar = (
    <AgentAvatar
      environmentId={props.environmentId}
      name={delegationAvatarName(...props.agent)}
      className={cn("size-5 shrink-0 rounded-full object-cover", props.className)}
    />
  );
  const { provider } = props;
  if (provider === undefined) return avatar;
  return (
    <ProviderInstanceIcon
      driverKind={provider.driverKind}
      displayName={provider.displayName}
      accentColor={provider.accentColor}
      acpRegistryAgentId={provider.acpRegistryAgentId}
      acpRegistryIconUrl={provider.acpRegistryIconUrl}
      showBadge={props.showBadge ?? false}
      badgeText={props.badgeText}
      badgePlacement="overlap"
      size="compact"
      className="shrink-0"
      logo={avatar}
    />
  );
}
