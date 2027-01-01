import type { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import type { ReactElement, ReactNode } from "react";

import { cn } from "../lib/utils";
import { AgentAvatar } from "./AgentAvatar";
import { delegationAvatarName } from "./agentAvatar.logic";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";

/**
 * Who did a delegated piece of work: the agent the delegation names (Ahrena Auto included), in the
 * environment's style, with the provider it ran on kept only as its account tab over the avatar.
 * A delegation naming no agent the app draws keeps what its caller drew before: `fallback`.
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
  /** What the caller drew before agents had avatars: the provider's icon with its badge. */
  fallback?: ReactNode;
}): ReactElement {
  const name = delegationAvatarName(...props.agent);
  if (name === null) return <>{props.fallback ?? null}</>;
  const avatar = (
    <AgentAvatar
      environmentId={props.environmentId}
      name={name}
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
