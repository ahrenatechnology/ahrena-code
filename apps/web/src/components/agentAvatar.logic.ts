import { AGENT_AVATAR_NAMES, type AgentAvatarStyle } from "@t3tools/contracts";

/** Every agent with a drawn animal; an agent outside it keeps its Personagens image. */
const ANIMALS: ReadonlySet<string> = new Set(AGENT_AVATAR_NAMES);

const asset = (path: string) => `${import.meta.env.BASE_URL}agents/${path}.jpg`;

/**
 * The image for an agent (or `"auto"`) in a style. `custom` is its applied upload, drawn only
 * under Custom. Auto's image never depends on its display name.
 */
export function agentAvatarSrc(
  style: AgentAvatarStyle,
  name: string,
  custom: string | null,
): string {
  if (style === "custom" && custom !== null) return custom;
  if (name === "auto")
    return asset(style === "animals" ? "animal/auto-animal" : "cartoon/auto-character");
  return asset(style === "animals" && ANIMALS.has(name) ? `animal/${name}` : `cartoon/${name}`);
}
