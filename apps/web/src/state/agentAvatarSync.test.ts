import { EnvironmentId, type ServerSettingsPatch } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type AvatarSlot,
  type AvatarSyncEnvironment,
  type AvatarSyncPorts,
  planAgentAvatarSync,
  startAgentAvatarSync,
} from "./agentAvatarSync";

const MAC = EnvironmentId.make("mac");
const WORKSTATION = EnvironmentId.make("workstation");
const LAPTOP = EnvironmentId.make("laptop");

type FakeServer = {
  settings: AvatarSyncEnvironment["settings"];
  images: Map<AvatarSlot, Uint8Array>;
  /** `false` plays an older server: it drops the stamp, never reports one, lacks the capability. */
  readonly stamps: boolean;
};

/** Environments that behave like the avatar endpoints and settings writer of a real server. */
function fakeEnvironments() {
  let clock = Date.parse("2027-01-01T12:00:00.000Z");
  const servers = new Map<EnvironmentId, FakeServer>();
  const previews = new Map<string, Uint8Array>();
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  const now = () => new Date((clock += 1000)).toISOString();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const server = (id: EnvironmentId) => servers.get(id)!;
  const setRevision = (id: EnvironmentId, slot: AvatarSlot, revision: string) => {
    const s = server(id);
    s.settings =
      slot === "auto"
        ? { ...s.settings, autoIconRevision: revision }
        : {
            ...s.settings,
            agentAvatarRevisions: { ...s.settings.agentAvatarRevisions, [slot]: revision },
          };
    if (s.stamps) s.settings = { ...s.settings, agentAvatarsUpdatedAt: now() };
    notify();
  };

  const ports: AvatarSyncPorts = {
    image: async (id, slot) => {
      calls.push(`image ${id} ${slot}`);
      const bytes = server(id).images.get(slot);
      return bytes ? new Blob([bytes.slice()], { type: "image/png" }) : null;
    },
    upload: async (id, slot, bytes) => {
      calls.push(`upload ${id} ${slot}`);
      const previewId = `preview-${previews.size}`;
      previews.set(previewId, bytes);
      return { previewId };
    },
    accept: async (id, slot, previewId) => {
      calls.push(`accept ${id} ${slot}`);
      server(id).images.set(slot, previews.get(previewId)!);
      setRevision(id, slot, `rev-${previewId}`);
    },
    remove: async (id, slot) => {
      calls.push(`remove ${id} ${slot}`);
      server(id).images.delete(slot);
      setRevision(id, slot, "");
    },
    updateSettings: async (id, patch: ServerSettingsPatch) => {
      calls.push(`settings ${id} ${JSON.stringify(patch)}`);
      const s = server(id);
      const styleChanged =
        patch.agentAvatarStyle !== undefined &&
        patch.agentAvatarStyle !== s.settings.agentAvatarStyle;
      s.settings = {
        ...s.settings,
        ...(patch.agentAvatarStyle !== undefined
          ? { agentAvatarStyle: patch.agentAvatarStyle }
          : {}),
      };
      if (s.stamps) {
        if (patch.agentAvatarsUpdatedAt !== undefined)
          s.settings = { ...s.settings, agentAvatarsUpdatedAt: patch.agentAvatarsUpdatedAt };
        else if (styleChanged) s.settings = { ...s.settings, agentAvatarsUpdatedAt: now() };
      }
      notify();
    },
  };

  return {
    calls,
    ports,
    add(
      id: EnvironmentId,
      options: {
        readonly stamps?: boolean;
        readonly style?: FakeServer["settings"]["agentAvatarStyle"];
        /** The stamp the server starts with; `""` is a server that never changed its avatars. */
        readonly updatedAt?: string;
        readonly images?: ReadonlyArray<readonly [AvatarSlot, Uint8Array]>;
      } = {},
    ) {
      const images = new Map(options.images ?? []);
      const revisions = Object.fromEntries(
        [...images.keys()].filter((slot) => slot !== "auto").map((slot) => [slot, `seed-${slot}`]),
      );
      servers.set(id, {
        settings: {
          agentAvatarStyle: options.style ?? "characters",
          agentAvatarRevisions: revisions,
          autoIconRevision: images.has("auto") ? "seed-auto" : "",
          agentAvatarsUpdatedAt:
            (options.stamps ?? true) ? (options.updatedAt ?? "2026-12-01T00:00:00.000Z") : "",
        },
        images,
        stamps: options.stamps ?? true,
      });
      notify();
    },
    server,
    /** What the person does on one environment's Settings page. */
    async pickStyle(id: EnvironmentId, style: FakeServer["settings"]["agentAvatarStyle"]) {
      await ports.updateSettings(id, { agentAvatarStyle: style });
    },
    async uploadImage(id: EnvironmentId, slot: AvatarSlot, bytes: Uint8Array) {
      const { previewId } = await ports.upload(id, slot, bytes);
      await ports.accept(id, slot, previewId);
    },
    readEnvironments: (): AvatarSyncEnvironment[] =>
      [...servers.entries()].map(([environmentId, s]) => ({
        environmentId,
        agentAvatarSyncVersion: s.stamps ? (1 as const) : undefined,
        settings: s.settings,
      })),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

function start(fake: ReturnType<typeof fakeEnvironments>) {
  return startAgentAvatarSync({
    readEnvironments: fake.readEnvironments,
    subscribe: fake.subscribe,
    ports: fake.ports,
  });
}

const PNG_A = new Uint8Array([1, 2, 3]);
const PNG_B = new Uint8Array([4, 5, 6]);

describe("agent avatar sync", () => {
  it("#S2/AC-1 choosing Animais on the Mac brings Animais to the workstation with no action there", async () => {
    const fake = fakeEnvironments();
    fake.add(MAC);
    fake.add(WORKSTATION);
    const sync = start(fake);
    await fake.pickStyle(WORKSTATION, "characters");
    await fake.pickStyle(MAC, "animals");
    await sync.settled();
    expect(fake.server(WORKSTATION).settings.agentAvatarStyle).toBe("animals");
    sync.dispose();
  });

  it("#S2/AC-2 uploading, replacing and removing a Custom image for Athena and Auto shows the same on the other", async () => {
    const fake = fakeEnvironments();
    fake.add(MAC);
    fake.add(WORKSTATION);
    const sync = start(fake);
    await fake.pickStyle(MAC, "custom");
    await fake.uploadImage(MAC, "athena", PNG_A);
    await fake.uploadImage(MAC, "auto", PNG_A);
    await sync.settled();
    expect(fake.server(WORKSTATION).settings.agentAvatarStyle).toBe("custom");
    expect(fake.server(WORKSTATION).images.get("athena")).toEqual(PNG_A);
    expect(fake.server(WORKSTATION).images.get("auto")).toEqual(PNG_A);

    await fake.uploadImage(MAC, "athena", PNG_B);
    await sync.settled();
    expect(fake.server(WORKSTATION).images.get("athena")).toEqual(PNG_B);

    await fake.ports.remove(MAC, "athena");
    await fake.ports.remove(MAC, "auto");
    await sync.settled();
    expect(fake.server(WORKSTATION).images.has("athena")).toBe(false);
    expect(fake.server(WORKSTATION).images.has("auto")).toBe(false);
    expect(fake.server(WORKSTATION).settings.autoIconRevision).toBe("");
    sync.dispose();
  });

  it("#S2/AC-1 a workstation that never changed its avatars receives Animais picked on the Mac", async () => {
    const fake = fakeEnvironments();
    fake.add(MAC, { updatedAt: "" });
    fake.add(WORKSTATION, { updatedAt: "" });
    const sync = start(fake);
    await fake.pickStyle(MAC, "animals");
    await sync.settled();
    expect(fake.server(WORKSTATION).settings.agentAvatarStyle).toBe("animals");
    expect(fake.server(WORKSTATION).settings.agentAvatarsUpdatedAt).toBe(
      fake.server(MAC).settings.agentAvatarsUpdatedAt,
    );
    sync.dispose();
  });

  it("#S2/AC-1 the local write starts a pass by itself, with no other event", async () => {
    const fake = fakeEnvironments();
    fake.add(MAC);
    fake.add(WORKSTATION);
    const sync = start(fake);
    await sync.settled();
    // Only the Mac's own settings change is reported; nothing else calls sync.
    await fake.uploadImage(MAC, "athena", PNG_A);
    await sync.settled();
    expect(fake.server(WORKSTATION).images.get("athena")).toEqual(PNG_A);
    sync.dispose();
  });

  it("does nothing while every capable environment has never changed its avatars", async () => {
    const fake = fakeEnvironments();
    fake.add(MAC, { updatedAt: "", style: "animals" });
    fake.add(WORKSTATION, { updatedAt: "" });
    const sync = start(fake);
    await sync.settled();
    expect(fake.calls).toEqual([]);
    expect(fake.server(WORKSTATION).settings.agentAvatarStyle).toBe("characters");
    sync.dispose();
  });

  it("#S2/AC-3 the newest wins, both end on the source's timestamp and a second pass changes nothing", async () => {
    const fake = fakeEnvironments();
    fake.add(MAC);
    fake.add(WORKSTATION);
    await fake.pickStyle(WORKSTATION, "custom");
    await fake.uploadImage(WORKSTATION, "athena", PNG_B);
    await fake.pickStyle(MAC, "animals");
    const source = fake.server(MAC).settings.agentAvatarsUpdatedAt;
    const sync = start(fake);
    await sync.settled();
    expect(fake.server(WORKSTATION).settings.agentAvatarStyle).toBe("animals");
    expect(fake.server(WORKSTATION).images.has("athena")).toBe(false);
    expect(fake.server(WORKSTATION).settings.agentAvatarsUpdatedAt).toBe(source);
    expect(fake.server(MAC).settings.agentAvatarsUpdatedAt).toBe(source);

    const before = fake.calls.length;
    sync.sync();
    await sync.settled();
    expect(fake.calls.slice(before)).toEqual([]);
    sync.dispose();
  });

  it("#S2/AC-3 compares timestamps as instants, not as text", () => {
    const plan = planAgentAvatarSync([
      {
        environmentId: MAC,
        agentAvatarSyncVersion: 1,
        settings: {
          agentAvatarStyle: "animals",
          agentAvatarRevisions: {},
          autoIconRevision: "",
          agentAvatarsUpdatedAt: "2027-01-01T12:00:00.000-03:00",
        },
      },
      {
        environmentId: WORKSTATION,
        agentAvatarSyncVersion: 1,
        settings: {
          agentAvatarStyle: "characters",
          agentAvatarRevisions: {},
          autoIconRevision: "",
          agentAvatarsUpdatedAt: "2027-01-01T14:00:00.000Z",
        },
      },
    ]);
    expect(plan?.source.environmentId).toBe(MAC);
    expect(plan?.targets.map((target) => target.environmentId)).toEqual([WORKSTATION]);
  });

  it("#S2/AC-4 a later environment with an older stamp catches up, and a newer one updates the others", async () => {
    const fake = fakeEnvironments();
    fake.add(MAC);
    await fake.pickStyle(MAC, "custom");
    const sync = start(fake);
    await fake.pickStyle(MAC, "animals");
    await sync.settled();
    fake.add(WORKSTATION, { style: "custom", updatedAt: "2026-12-31T00:00:00.000Z" });
    await sync.settled();
    expect(fake.server(WORKSTATION).settings.agentAvatarStyle).toBe("animals");

    fake.add(LAPTOP, {
      style: "custom",
      updatedAt: "2027-06-01T00:00:00.000Z",
      images: [["apollo", PNG_A]],
    });
    await sync.settled();
    for (const id of [MAC, WORKSTATION]) {
      expect(fake.server(id).settings.agentAvatarStyle).toBe("custom");
      expect(fake.server(id).images.get("apollo")).toEqual(PNG_A);
    }
    sync.dispose();
  });

  it("#S2/AC-4 a capable environment connecting with an empty stamp is brought up to date", async () => {
    const fake = fakeEnvironments();
    fake.add(MAC);
    const sync = start(fake);
    await fake.pickStyle(MAC, "animals");
    await sync.settled();
    fake.add(WORKSTATION, { updatedAt: "" });
    await sync.settled();
    expect(fake.server(WORKSTATION).settings.agentAvatarStyle).toBe("animals");
    expect(fake.server(MAC).settings.agentAvatarStyle).toBe("animals");
    sync.dispose();
  });

  it("#S2/AC-5 an environment whose server lacks the capability is left alone and the others still sync", async () => {
    const fake = fakeEnvironments();
    fake.add(MAC);
    fake.add(WORKSTATION);
    fake.add(LAPTOP, { stamps: false });
    const sync = start(fake);
    await fake.pickStyle(WORKSTATION, "characters");
    await fake.pickStyle(MAC, "animals");
    await sync.settled();
    expect(fake.server(WORKSTATION).settings.agentAvatarStyle).toBe("animals");
    expect(fake.server(LAPTOP).settings.agentAvatarStyle).toBe("characters");
    expect(fake.calls.filter((call) => call.includes(LAPTOP))).toEqual([]);
    sync.dispose();
  });

  it("does no work while every environment agrees", async () => {
    const fake = fakeEnvironments();
    fake.add(MAC);
    fake.add(WORKSTATION);
    const sync = start(fake);
    await sync.settled();
    expect(fake.calls).toEqual([]);
    sync.dispose();
  });
});
