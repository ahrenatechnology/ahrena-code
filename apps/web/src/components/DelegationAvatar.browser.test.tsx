import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { DelegationAvatar } from "./DelegationAvatar";
import { ProviderSubagentBar } from "./chat/ProviderSubagentBar";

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
vi.mock(import("../hooks/useSettings"), async (original) => {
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
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  usePreparedConnection: (() => Option.some(connection)) as never,
}));
// One object, as the store hands back: a new one per render would refetch the images forever.
const connection = vi.hoisted(() => ({ environmentId: "env" }));

const environmentId = EnvironmentId.make("env");

const provider = {
  instanceId: ProviderInstanceId.make("claude-ultra"),
  driverKind: ProviderDriverKind.make("claudeAgent"),
  displayName: "Barte Ultra",
};
const portraits = (root: Element) =>
  Array.from(root.querySelectorAll("img"), (img) => img.getAttribute("src") ?? "");

describe("a delegation's mark", () => {
  it("#B2/AC-5 draws a workflow agent step's agent, with the account badge over it", async () => {
    current.set({ ...DEFAULT_SERVER_SETTINGS, agentAvatarStyle: "characters" });
    await using screen = await render(
      <DelegationAvatar
        environmentId={environmentId}
        agent={["ahrena-engineering-code-review:argos"]}
        provider={provider}
        showBadge
      />,
    );
    expect(portraits(screen.container)).toEqual([
      expect.stringMatching(/agents\/cartoon\/argos\.jpg$/),
    ]);
    expect(screen.container.querySelector("svg")).toBeNull();
    expect(screen.container.textContent).toBe("BU");
  });

  it("#B2/AC-5 draws what the caller drew before for a step with no agent the app draws", async () => {
    current.set({ ...DEFAULT_SERVER_SETTINGS, agentAvatarStyle: "characters" });
    await using screen = await render(
      <DelegationAvatar
        environmentId={environmentId}
        agent={[null, "Explore"]}
        provider={provider}
        fallback={<span data-testid="provider-icon">BU</span>}
      />,
    );
    expect(portraits(screen.container)).toEqual([]);
    expect(screen.container.querySelector("[data-testid=provider-icon]")).not.toBeNull();
  });

  it("#B2/AC-5 draws Ahrena Auto when the delegation is Ahrena Auto", async () => {
    current.set({ ...DEFAULT_SERVER_SETTINGS, agentAvatarStyle: "characters" });
    await using screen = await render(
      <DelegationAvatar environmentId={environmentId} agent={["auto"]} provider={provider} />,
    );
    expect(portraits(screen.container)).toEqual([
      expect.stringMatching(/agents\/cartoon\/auto-character\.jpg$/),
    ]);
  });
});

describe("the provider subagent bar", () => {
  const bar = (agentName: string | null) => (
    <ProviderSubagentBar
      provider={
        {
          ...provider,
          enabled: true,
          installed: true,
          isDefault: false,
          isAvailable: true,
        } as never
      }
      showInstanceBadge
      modelLabel="Opus 5.5"
      effortLabel={null}
      status={null}
      onOpenParent={null}
      environmentId={environmentId}
      agentName={agentName}
    />
  );

  it("#B2/AC-5 draws the subagent's agent from its provider type, keeping the model text", async () => {
    current.set({ ...DEFAULT_SERVER_SETTINGS, agentAvatarStyle: "characters" });
    await using screen = await render(bar("ahrena-engineering-frontend:iris"));
    expect(portraits(screen.container)).toEqual([
      expect.stringMatching(/agents\/cartoon\/iris\.jpg$/),
    ]);
    expect(screen.container.textContent).toContain("Opus 5.5");
    expect(screen.container.textContent).toContain("BU");
  });

  it("#B2/AC-5 keeps the provider icon and its account badge when the subagent names no agent", async () => {
    current.set({ ...DEFAULT_SERVER_SETTINGS, agentAvatarStyle: "characters" });
    for (const agentName of [null, "Explore", "general-purpose"]) {
      await using screen = await render(bar(agentName));
      expect(portraits(screen.container)).toEqual([]);
      expect(screen.container.querySelector("svg")).not.toBeNull();
      expect(screen.container.textContent).toContain("BU");
      expect(screen.container.textContent).toContain("Opus 5.5");
    }
  });
});
