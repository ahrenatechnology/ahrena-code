import { describe, expect, it } from "vite-plus/test";

import { agentAvatarSrc, delegationAvatarName } from "./agentAvatar.logic";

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

describe("delegationAvatarName", () => {
  it("#B2/AC-5 resolves a provider subagent type with its plugin prefix", () => {
    expect(delegationAvatarName("ahrena-engineering-frontend:iris")).toBe("iris");
    expect(delegationAvatarName("ahrena-engineering-code-review:Argos")).toBe("argos");
  });

  it("#B2/AC-5 resolves a bare agent name or label", () => {
    expect(delegationAvatarName("athena")).toBe("athena");
    expect(delegationAvatarName(" Daedalus ")).toBe("daedalus");
  });

  it("#B2/AC-5 takes the first candidate that names a drawn agent", () => {
    expect(delegationAvatarName(null, undefined, "Explore", "apollo")).toBe("apollo");
  });

  it("#B2/AC-5 resolves Ahrena Auto only when the delegation is Ahrena Auto", () => {
    expect(delegationAvatarName("auto")).toBe("auto");
    expect(delegationAvatarName(null, "Auto")).toBe("auto");
  });

  it("#B2/AC-5 resolves nothing for an unknown or missing agent, so the provider icon stays", () => {
    expect(delegationAvatarName("Explore")).toBeNull();
    expect(delegationAvatarName("general-purpose")).toBeNull();
    expect(delegationAvatarName(null, undefined, "")).toBeNull();
    expect(delegationAvatarName()).toBeNull();
  });
});
