/**
 * The agent a thread an agent opens starts with when the call names none, as the composer
 * picks it for a chat a person opens (`readDraftAgent` in the web app).
 */
import {
  AHRENA_AUTO_ID,
  defaultFrameworkAgentSelection,
  type FrameworkAgentSelection,
  type ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";

export function newThreadAgentSelection(
  settings: ServerSettings,
  input: {
    readonly projectId: ProjectId;
    readonly driver: string | undefined;
    /** The role the calling thread runs as, if a thread called. */
    readonly callerRole: string | undefined;
  },
): FrameworkAgentSelection | undefined {
  // This server runs Auto and every driver's universal runtime, as its config advertises.
  const selection = defaultFrameworkAgentSelection({
    settings,
    projectId: input.projectId,
    driver: input.driver,
    universalRuntime: true,
    autoAvailable: true,
  });
  // A default never gives a thread its caller's role, which self-delegation refuses; Auto is no role.
  if (selection === null) return undefined;
  return selection.id !== AHRENA_AUTO_ID && selection.id === input.callerRole
    ? undefined
    : selection;
}
