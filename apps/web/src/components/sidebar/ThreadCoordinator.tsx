import { AHRENA_AUTO_ID, FRAMEWORK_AGENTS } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { BotIcon } from "lucide-react";
import { useGT } from "gt-react";

export function ThreadCoordinator({ thread }: { thread: EnvironmentThreadShell }) {
  const gt = useGT();
  const automatic = thread.agentSelection?.id === AHRENA_AUTO_ID;
  const id = automatic
    ? (thread.autoState?.coordinatorAgent?.id ?? thread.autoState?.activeAgent.id)
    : thread.agentSelection?.id;
  const agent = FRAMEWORK_AGENTS.find((candidate) => candidate.id === id);
  const name = agent
    ? agent.name[0]!.toUpperCase() + agent.name.slice(1)
    : automatic
      ? "Ahrena Auto"
      : "Ahrena";
  return (
    <span
      aria-label={gt`Coordinating agent: ${{ name }}`}
      className="inline-flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground"
    >
      {agent ? (
        <img
          src={`${import.meta.env.BASE_URL}agents/cartoon/${agent.name}.jpg`}
          alt=""
          className="size-4 shrink-0 rounded-full object-cover"
        />
      ) : (
        <BotIcon aria-hidden className="size-4 shrink-0" />
      )}
      <span className="truncate">{automatic && agent ? gt`Auto · ${{ name }}` : name}</span>
    </span>
  );
}
