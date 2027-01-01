import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { SubagentAvatar } from "./V2LifecycleRow";

// The environment's settings as a store: a style switch reaches subscribers, as the live atom does.
const current = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let settings: Partial<ServerSettings> = {};
  return {
    get: () => settings,
    set: (next: Partial<ServerSettings>) => {
      settings = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the avatar reads the chat's environment settings from the live store.
vi.mock(import("../../hooks/useSettings"), async (original) => {
  const { useSyncExternalStore } = await import("react");
  return {
    ...(await original()),
    useEnvironmentSettings: ((_id: unknown, select?: (settings: unknown) => unknown) => {
      const settings = useSyncExternalStore(current.subscribe, current.get);
      return select ? select(settings) : settings;
    }) as never,
  };
});
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the avatar reads the chat's connection from the live store.
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  usePreparedConnection: (() => Option.some(connection)) as never,
}));
// One object, as the store hands back: a new one per render would refetch the images forever.
const connection = vi.hoisted(() => ({ environmentId: "env" }));

const environmentId = EnvironmentId.make("env");

describe("the timeline subagent header avatar", () => {
  const header = (agentName: string | undefined) => (
    <SubagentAvatar
      driver={ProviderDriverKind.make("claudeAgent")}
      displayName="Barte Ultra"
      showBadge
      anyInstanceBadge
      plain
      agentName={agentName}
      environmentId={environmentId}
    />
  );
  const portraits = (root: Element) =>
    Array.from(root.querySelectorAll("img"), (img) => img.getAttribute("src") ?? "");

  it("#B2/AC-1 #B2/AC-2 draws the agent's avatar in the chosen style, with the account badge over it", async () => {
    current.set({ ...DEFAULT_SERVER_SETTINGS, agentAvatarStyle: "characters" });
    await using screen = await render(header("athena"));
    expect(portraits(screen.container)).toEqual([
      expect.stringMatching(/agents\/cartoon\/athena\.jpg$/),
    ]);
    expect(screen.container.querySelector("svg")).toBeNull();
    expect(screen.container.textContent).toBe("BU");

    await act(() => current.set({ ...DEFAULT_SERVER_SETTINGS, agentAvatarStyle: "animals" }));
    await expect
      .poll(() => portraits(screen.container))
      .toEqual([expect.stringMatching(/agents\/animal\/athena\.jpg$/)]);
    expect(screen.container.textContent).toBe("BU");
  });

  it("#B2/AC-5 resolves a provider-native subagent from its plugin-prefixed type", async () => {
    current.set({ ...DEFAULT_SERVER_SETTINGS, agentAvatarStyle: "characters" });
    await using screen = await render(header("ahrena-engineering-frontend:iris"));
    expect(portraits(screen.container)).toEqual([
      expect.stringMatching(/agents\/cartoon\/iris\.jpg$/),
    ]);
    expect(screen.container.textContent).toBe("BU");
  });

  it("#B2/AC-5 draws Ahrena Auto, never the provider icon, for an unknown or missing agent", async () => {
    current.set({ ...DEFAULT_SERVER_SETTINGS, agentAvatarStyle: "animals" });
    for (const agentName of [undefined, "Explore", "general-purpose"]) {
      await using screen = await render(header(agentName));
      expect(portraits(screen.container)).toEqual([
        expect.stringMatching(/agents\/animal\/auto-animal\.jpg$/),
      ]);
      expect(screen.container.querySelector("svg")).toBeNull();
      expect(screen.container.textContent).toBe("BU");
    }
  });
});
