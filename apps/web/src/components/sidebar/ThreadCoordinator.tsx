import {
  AHRENA_AUTO_ID,
  DEFAULT_AUTO_DISPLAY_NAME,
  FRAMEWORK_AGENTS,
  coordinatingAgentId,
} from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { BotIcon } from "lucide-react";
import { useGT } from "gt-react";
import type { ReactElement } from "react";

import { AgentAvatar } from "../AgentAvatar";

export function ThreadCoordinator({
  thread,
  autoName = DEFAULT_AUTO_DISPLAY_NAME,
}: {
  thread: EnvironmentThreadShell;
  autoName?: string;
}): ReactElement {
  const gt = useGT();
  const automatic = thread.agentSelection?.id === AHRENA_AUTO_ID;
  const id = coordinatingAgentId(thread);
  const agent = FRAMEWORK_AGENTS.find((candidate) => candidate.id === id);
  const agentName = agent ? agent.name[0]!.toUpperCase() + agent.name.slice(1) : undefined;
  const specialist = automatic ? agentName : undefined;
  const name = automatic
    ? specialist
      ? gt`${{ autoName }} · ${{ specialist }}`
      : autoName
    : (agentName ?? "Ahrena");
  return (
    <span
      aria-label={gt`Coordinating agent: ${{ name }}`}
      className="inline-flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground"
    >
      {agent || automatic ? (
        <AgentAvatar
          environmentId={thread.environmentId}
          name={automatic ? "auto" : agent!.name}
          className="size-4 shrink-0 rounded-full object-cover"
        />
      ) : (
        <BotIcon aria-hidden className="size-4 shrink-0" />
      )}
      <span className="truncate">{name}</span>
    </span>
  );
}
