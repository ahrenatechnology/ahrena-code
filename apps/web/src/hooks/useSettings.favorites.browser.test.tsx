import { mergeChatGroupState, mutateChatGroupState } from "@t3tools/shared/chatGroups";
import { RegistryContext } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_CLIENT_SETTINGS,
  type ChatGroupSyncState,
  EnvironmentId,
  ProviderInstanceId,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import {
  AVAILABLE_CONNECTION_STATE,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render, type Screen } from "../../test/render";

const state = vi.hoisted(() => ({
  catalog: null as unknown as Atom.Writable<{
    readonly isReady: boolean;
    readonly entries: ReadonlyMap<string, unknown>;
  }>,
  settings: new Map<string, unknown>(),
  configs: new Map<string, unknown>(),
  syncGroups: vi.fn(),
  connections: new Map<
    EnvironmentId,
    Atom.Writable<AsyncResult.AsyncResult<SupervisorConnectionState>>
  >(),
  persist: vi.fn(),
}));

vi.mock(import("~/connection/catalog"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  state.catalog = Atom.keepAlive(
    Atom.make<{ readonly isReady: boolean; readonly entries: ReadonlyMap<string, unknown> }>({
      isReady: true,
      entries: new Map(),
    }),
  );
  return {
    ...actual,
    environmentCatalog: {
      ...actual.environmentCatalog,
      catalogValueAtom: state.catalog as never,
      stateAtom: ((id: EnvironmentId) => state.connections.get(id)) as never,
    },
  };
});
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));
vi.mock("~/localApi", () => ({
  ensureLocalApi: () => ({
    persistence: {
      getClientSettings: async () => ({ favorites: [{ provider, model }] }),
      setClientSettings: async () => undefined,
    },
  }),
}));

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const Effect = await import("effect/Effect");
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: ((id: EnvironmentId) => state.settings.get(id)) as never,
      configValueAtom: ((id: EnvironmentId) => state.configs.get(id) ?? Atom.make(null)) as never,
      syncChatGroups: {
        ...actual.serverEnvironment.syncChatGroups,
        run: (_registry: unknown, input: unknown) =>
          Effect.promise(() => state.syncGroups(input) as Promise<ChatGroupSyncState>),
      } as never,
      updateSettings: {
        ...actual.serverEnvironment.updateSettings,
        run: (_registry: unknown, input: unknown) =>
          Effect.promise(
            () =>
              state.persist(input) as Promise<
                AsyncResult.Success<ServerSettings> | AsyncResult.Failure<ServerSettings, Error>
              >,
          ).pipe(
            Effect.flatMap((result) =>
              result._tag === "Failure"
                ? Effect.failCause(result.cause)
                : Effect.succeed(result.value),
            ),
          ),
      } as never,
    },
  };
});
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => state.persist) as never,
}));

import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  ensureClientSettingsHydrated,
  startModelPreferencesMigration,
  startChatGroupSynchronization,
  __setClientSettingsForTests,
  getClientSettings,
  persistClientSettingsUpdate,
  useToggleEnvironmentModelFavorite,
} from "./useSettings";

const primaryId = EnvironmentId.make("primary");
const remoteId = EnvironmentId.make("remote");
const provider = ProviderInstanceId.make("codex_work");
const model = "gpt-6.1-sol";
const initialSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  favorites: [],
  providerModelPreferences: {},
} satisfies ServerSettings;
interface Write {
  environmentId: EnvironmentId;
  patch: ServerSettingsPatch;
  finish: (success?: boolean) => void;
}

const settingsAtom = (id: EnvironmentId) =>
  state.settings.get(id) as Atom.Writable<ServerSettings | null>;

function FavoriteEditor({
  environmentId,
  toggles,
  onClicked,
}: {
  environmentId: EnvironmentId;
  toggles: Array<() => Promise<void>>;
  onClicked: (pending: Promise<void>) => void;
}) {
  const toggle = useToggleEnvironmentModelFavorite(environmentId);
  const onClick = () => toggle(provider, model);
  toggles.push(onClick);
  return <button onClick={() => onClicked(onClick())}>Toggle favorite</button>;
}

async function setup() {
  await using stack = new AsyncDisposableStack();
  const registry = stack.adopt(AtomRegistry.make(), (registry) => registry.dispose());
  state.settings.clear();
  state.connections.clear();
  const durable = new Map<EnvironmentId, ServerSettings>();
  const toggles: Array<() => Promise<void>> = [];
  const writes: Write[] = [];
  let pendingClick: Promise<void> | undefined;
  for (const id of [primaryId, remoteId]) {
    state.settings.set(id, Atom.make<ServerSettings | null>(initialSettings));
    durable.set(id, initialSettings);
  }
  state.persist.mockReset().mockImplementation(
    ({
      environmentId,
      input,
    }: {
      environmentId: EnvironmentId;
      input: { patch: ServerSettingsPatch };
    }) =>
      new Promise((resolve) => {
        writes.push({
          environmentId,
          patch: input.patch,
          finish: (success = true) => {
            if (!success) {
              resolve(AsyncResult.failure(Cause.fail(new Error("save failed"))));
              return;
            }
            const settings = applyServerSettingsPatch(durable.get(environmentId)!, input.patch);
            durable.set(environmentId, settings);
            resolve(AsyncResult.success(settings));
          },
        });
      }),
  );

  const environment = stack.move();
  let screen: Screen | undefined;
  const show = async (ui: ReactNode) => {
    const tree = <RegistryContext.Provider value={registry}>{ui}</RegistryContext.Provider>;
    if (screen) await screen.rerender(tree);
    else screen = environment.use(await render(tree));
  };

  return {
    registry,
    durable,
    toggles,
    writes,
    show,
    mount: (environmentId = primaryId) =>
      show(
        <FavoriteEditor
          environmentId={environmentId}
          toggles={toggles}
          onClicked={(pending) => {
            pendingClick = pending;
          }}
        />,
      ),
    click(): Promise<void> {
      screen!.container.querySelector("button")!.click();
      return pendingClick!;
    },
    [Symbol.asyncDispose]: () => environment.disposeAsync(),
  };
}

describe("environment favorite toggles", () => {
  it.each([false])(
    "toggles twice before any server echo when initially favorited=%s",
    async (initiallyFavorited) => {
      await using fixture = await setup();
      const { registry, durable, writes, mount, click } = fixture;
      const favorites = initiallyFavorited ? [{ provider, model }] : [];
      const settings = { ...initialSettings, favorites };
      registry.set(settingsAtom(primaryId), settings);
      durable.set(primaryId, settings);
      await mount();
      const first = click();
      const second = click();
      await act(async () => {});
      expect(writes.map((write) => write.patch.setModelFavorites?.[0]?.favorite)).toEqual([
        !initiallyFavorited,
        initiallyFavorited,
      ]);
      writes[0]!.finish();
      await first;
      writes[1]!.finish();
      await second;
      expect(durable.get(primaryId)!.favorites).toEqual(favorites);
    },
  );
});

describe("legacy model preferences migration", () => {
  it.each(["succeeds", "fails"] as const)(
    "waits for connection and retries only after reconnect when the first save %s",
    async (outcome) => {
      await using _fixture = await setup();
      const environmentId = EnvironmentId.make(`migration-${outcome}`);
      const otherId = EnvironmentId.make(`other-${outcome}`);
      for (const id of [environmentId, otherId]) {
        state.settings.set(
          id,
          Atom.keepAlive(Atom.make<ServerSettings | null>(DEFAULT_SERVER_SETTINGS)),
        );
        state.connections.set(
          id,
          Atom.keepAlive(
            Atom.make<AsyncResult.AsyncResult<SupervisorConnectionState>>(
              AsyncResult.success(AVAILABLE_CONNECTION_STATE),
            ),
          ),
        );
      }
      let finishFirstSave = () => {};
      const firstSave = new Promise((resolve) => {
        finishFirstSave = () =>
          resolve(
            outcome === "succeeds"
              ? AsyncResult.success(DEFAULT_SERVER_SETTINGS)
              : AsyncResult.failure(Cause.fail(new Error("save failed"))),
          );
      });
      state.persist
        .mockReturnValueOnce(firstSave)
        .mockResolvedValue(AsyncResult.success(DEFAULT_SERVER_SETTINGS));
      const connect = (id: EnvironmentId, generation: number) =>
        appAtomRegistry.set(
          state.connections.get(id)!,
          AsyncResult.success({
            ...AVAILABLE_CONNECTION_STATE,
            desired: true,
            generation,
            phase: "connected",
          }),
        );
      const pushSettings = (id = environmentId) =>
        appAtomRegistry.set(settingsAtom(id), { ...DEFAULT_SERVER_SETTINGS });
      const migration = (id: EnvironmentId) => ({
        environmentId: id,
        input: { patch: { migrateModelPreferences: { favorites: [{ provider, model }] } } },
      });

      appAtomRegistry.set(state.catalog, {
        isReady: true,
        entries: new Map([
          [environmentId, {}],
          [otherId, {}],
        ]),
      });
      using _migration = { [Symbol.dispose]: startModelPreferencesMigration() };
      await ensureClientSettingsHydrated();
      pushSettings();
      expect(state.persist).not.toHaveBeenCalled();

      connect(environmentId, 1);
      expect(state.persist).toHaveBeenCalledExactlyOnceWith(migration(environmentId));
      pushSettings();
      expect(state.persist).toHaveBeenCalledTimes(1);
      finishFirstSave();
      await firstSave;
      pushSettings();
      pushSettings();
      expect(state.persist).toHaveBeenCalledTimes(1);

      connect(otherId, 7);
      expect(state.persist).toHaveBeenLastCalledWith(migration(otherId));
      pushSettings(otherId);
      expect(state.persist).toHaveBeenCalledTimes(2);

      appAtomRegistry.set(
        state.connections.get(environmentId)!,
        AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, generation: 1 }),
      );
      pushSettings();
      expect(state.persist).toHaveBeenCalledTimes(2);
      connect(environmentId, 2);
      pushSettings();
      expect(state.persist.mock.calls).toEqual([
        [migration(environmentId)],
        [migration(otherId)],
        [migration(environmentId)],
      ]);
    },
  );
});

describe("chat group synchronization", () => {
  it("imports legacy groups once and merges agent edits from Workstation with local edits", async () => {
    await using _fixture = await setup();
    using restore = new DisposableStack();
    const previous = getClientSettings();
    restore.defer(() => __setClientSettingsForTests(previous));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarChatGroups: [
        {
          id: "platform",
          name: "Platform",
          collapsed: true,
          threadKeys: ["primary:chat", "remote:chat"],
        },
      ],
    });
    for (const id of [primaryId, remoteId]) {
      state.settings.set(
        id,
        Atom.keepAlive(Atom.make<ServerSettings | null>(DEFAULT_SERVER_SETTINGS)),
      );
      state.configs.set(id, Atom.keepAlive(Atom.make({ chatGroupsVersion: 1 })));
      state.connections.set(
        id,
        Atom.keepAlive(
          Atom.make<AsyncResult.AsyncResult<SupervisorConnectionState>>(
            AsyncResult.success({
              ...AVAILABLE_CONNECTION_STATE,
              desired: true,
              generation: 1,
              phase: "connected" as const,
            }),
          ),
        ),
      );
    }
    state.syncGroups
      .mockReset()
      .mockImplementation(
        async ({
          environmentId,
          input,
        }: {
          environmentId: EnvironmentId;
          input: { state: ChatGroupSyncState };
        }) => {
          const settings = appAtomRegistry.get(settingsAtom(environmentId))!;
          const chatGroupSync = mergeChatGroupState(settings.chatGroupSync, input.state);
          appAtomRegistry.set(settingsAtom(environmentId), { ...settings, chatGroupSync });
          return chatGroupSync;
        },
      );
    appAtomRegistry.set(state.catalog, {
      isReady: true,
      entries: new Map([
        [primaryId, {}],
        [remoteId, {}],
      ]),
    });
    using _sync = { [Symbol.dispose]: startChatGroupSynchronization() };
    await vi.waitFor(() =>
      expect(
        appAtomRegistry.get(settingsAtom(remoteId))?.chatGroupSync.chats["remote:chat"]?.groupId,
      ).toBe("platform"),
    );
    expect(getClientSettings().sidebarChatGroups[0]?.collapsed).toBe(true);
    const remote = appAtomRegistry.get(settingsAtom(remoteId))!;
    appAtomRegistry.set(settingsAtom(remoteId), {
      ...remote,
      chatGroupSync: mutateChatGroupState(
        remote.chatGroupSync,
        { action: "rename", groupId: "platform", name: "Platform work" },
        "remote-agent",
      ),
    });
    await persistClientSettingsUpdate((current) => ({
      ...current,
      sidebarChatGroups: current.sidebarChatGroups.map((g) => ({
        ...g,
        threadKeys: g.threadKeys.filter((key) => key !== "primary:chat"),
      })),
    }));
    await vi.waitFor(() => {
      expect(
        appAtomRegistry.get(settingsAtom(primaryId))?.chatGroupSync.groups.platform?.name,
      ).toBe("Platform work");
      expect(
        appAtomRegistry.get(settingsAtom(remoteId))?.chatGroupSync.chats["primary:chat"]?.groupId,
      ).toBeNull();
      expect(getClientSettings().sidebarChatGroups).toEqual([
        { id: "platform", name: "Platform work", collapsed: true, threadKeys: ["remote:chat"] },
      ]);
    });
  });
});
