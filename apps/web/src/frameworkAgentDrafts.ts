import * as Schema from "effect/Schema";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  DEFAULT_FRAMEWORK_AGENT,
  FRAMEWORK_REVISION,
  supportsFrameworkAgents,
  FrameworkAgentSelection,
  type EnvironmentId,
  type ProjectId,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type ComposerThreadTarget } from "./composerDraftStore";
import { resolveStorage } from "./lib/storage";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { serverEnvironment } from "./state/server";
const decodeAgentSelection = Schema.decodeSync(FrameworkAgentSelection);

export const agentDraftKey = (target: ComposerThreadTarget) =>
  typeof target === "string" ? target : scopedThreadKey(target);
export const useFrameworkAgentDrafts = create<{
  selections: Record<string, FrameworkAgentSelection | null>;
  setSelection: (key: string, value: FrameworkAgentSelection | null) => void;
}>()(
  persist(
    (set) => ({
      selections: {},
      setSelection: (key, value) =>
        set((state) => ({ selections: { ...state.selections, [key]: value } })),
    }),
    {
      name: "ahrena:agent-drafts:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
    },
  ),
);
export function readDraftAgent(
  target: ComposerThreadTarget,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  driver: string,
): FrameworkAgentSelection | null {
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  if (config?.frameworkCatalogRevision !== FRAMEWORK_REVISION) return null;
  const selections = useFrameworkAgentDrafts.getState().selections;
  const key = agentDraftKey(target);
  if (Object.hasOwn(selections, key))
    return selections[key] == null ? null : decodeAgentSelection(selections[key]);
  const defaults = appAtomRegistry.get(
    serverEnvironment.settingsValueAtom(environmentId),
  )?.frameworkAgentDefaults;
  if (defaults && Object.hasOwn(defaults, projectId))
    return defaults[projectId] == null ? null : decodeAgentSelection(defaults[projectId]);
  return supportsFrameworkAgents(driver) ? DEFAULT_FRAMEWORK_AGENT : null;
}
