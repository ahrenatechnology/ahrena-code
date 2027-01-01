import { AGENT_AVATAR_NAMES, type AgentAvatarName, type EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import type { ReactElement } from "react";

import { useEnvironmentSettings } from "../hooks/useSettings";
import { usePreparedConnection } from "../state/session";
import { agentAvatarSrc } from "./agentAvatar.logic";
import { type AvatarOwner, useCustomAvatarUrl } from "./settings/useAutoIconUrl";

const UPLOADABLE: ReadonlySet<string> = new Set(AGENT_AVATAR_NAMES);

const ownerOf = (name: string): AvatarOwner | null =>
  name === "auto" ? "auto" : UPLOADABLE.has(name) ? (name as AgentAvatarName) : null;

/**
 * An agent's avatar (`"auto"` for Ahrena Auto) in the style its environment chose. An upload is
 * fetched only under Custom; until it arrives the Personagens image shows.
 */
export function AgentAvatar(props: {
  environmentId: EnvironmentId;
  name: string;
  className: string;
  size?: number;
  alt?: string;
  loading?: "lazy";
}): ReactElement {
  const owner = ownerOf(props.name);
  const style = useEnvironmentSettings(props.environmentId, (s) => s.agentAvatarStyle);
  const revision = useEnvironmentSettings(props.environmentId, (s) =>
    s.agentAvatarStyle !== "custom" || owner === null
      ? ""
      : owner === "auto"
        ? s.autoIconRevision
        : (s.agentAvatarRevisions[owner] ?? ""),
  );
  const prepared = Option.getOrNull(usePreparedConnection(props.environmentId));
  const custom = useCustomAvatarUrl(prepared, owner ?? "auto", revision);
  return (
    <img
      src={agentAvatarSrc(style, props.name, custom)}
      alt={props.alt ?? ""}
      width={props.size}
      height={props.size}
      loading={props.loading}
      decoding="async"
      className={props.className}
    />
  );
}
