import { describe, expect, it } from "vite-plus/test";

import { agentAvatarSrc } from "./agentAvatar.logic";

const BASE = import.meta.env.BASE_URL;

describe("agentAvatarSrc", () => {
  it("#1325/AC-1 draws an agent's Personagens image by default", () => {
    expect(agentAvatarSrc("characters", "athena", null)).toBe(`${BASE}agents/cartoon/athena.jpg`);
  });

  it("#1325/AC-4 draws the agent's animal, or its Personagens image without one", () => {
    expect(agentAvatarSrc("animals", "athena", null)).toBe(`${BASE}agents/animal/athena.jpg`);
    expect(agentAvatarSrc("animals", "hermes", null)).toBe(`${BASE}agents/cartoon/hermes.jpg`);
  });

  it("#1325/AC-5 draws an upload only under Custom, else the Personagens image", () => {
    expect(agentAvatarSrc("custom", "argos", "blob:argos")).toBe("blob:argos");
    expect(agentAvatarSrc("custom", "argos", null)).toBe(`${BASE}agents/cartoon/argos.jpg`);
    expect(agentAvatarSrc("characters", "argos", "blob:argos")).toBe(
      `${BASE}agents/cartoon/argos.jpg`,
    );
    expect(agentAvatarSrc("animals", "argos", "blob:argos")).toBe(`${BASE}agents/animal/argos.jpg`);
  });

  it("#1325/AC-6 draws Mentor, the raven or the custom Auto icon for Auto", () => {
    expect(agentAvatarSrc("characters", "auto", "blob:auto")).toBe(
      `${BASE}agents/cartoon/auto-character.jpg`,
    );
    expect(agentAvatarSrc("animals", "auto", "blob:auto")).toBe(
      `${BASE}agents/animal/auto-animal.jpg`,
    );
    expect(agentAvatarSrc("custom", "auto", "blob:auto")).toBe("blob:auto");
    expect(agentAvatarSrc("custom", "auto", null)).toBe(`${BASE}agents/cartoon/auto-character.jpg`);
  });
});
