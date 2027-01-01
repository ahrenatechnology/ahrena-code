import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import {
  AGENT_AVATAR_NAMES,
  type AgentAvatarName,
  type EnvironmentId,
  type ServerConfig,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";

/** One stored avatar image: Ahrena Auto's icon or a catalog agent's avatar. */
export type AvatarSlot = "auto" | AgentAvatarName;

export interface AvatarSyncEnvironment {
  readonly environmentId: EnvironmentId;
  /** `1` when the server stamps `agentAvatarsUpdatedAt`; any other value keeps it out of the sync. */
  readonly agentAvatarSyncVersion: ServerConfig["agentAvatarSyncVersion"] | undefined;
  readonly settings: Pick<
    ServerSettings,
    "agentAvatarStyle" | "agentAvatarRevisions" | "autoIconRevision" | "agentAvatarsUpdatedAt"
  >;
}

/** The environment calls the sync copies through: the avatar endpoints and the settings writer. */
export interface AvatarSyncPorts {
  readonly image: (id: EnvironmentId, slot: AvatarSlot) => Promise<Blob | null>;
  readonly upload: (
    id: EnvironmentId,
    slot: AvatarSlot,
    bytes: Uint8Array,
  ) => Promise<{ readonly previewId: string }>;
  readonly accept: (id: EnvironmentId, slot: AvatarSlot, previewId: string) => Promise<unknown>;
  readonly remove: (id: EnvironmentId, slot: AvatarSlot) => Promise<unknown>;
  readonly updateSettings: (id: EnvironmentId, patch: ServerSettingsPatch) => Promise<unknown>;
}

const SLOTS: ReadonlyArray<AvatarSlot> = ["auto", ...AGENT_AVATAR_NAMES];

const revisionOf = (settings: AvatarSyncEnvironment["settings"], slot: AvatarSlot) =>
  slot === "auto" ? settings.autoIconRevision : (settings.agentAvatarRevisions[slot] ?? "");

/**
 * The stamp as an instant. An empty stamp is a capable server that never changed its avatars, so it
 * is the oldest possible: never newer than any set stamp.
 */
const instantOf = (environment: AvatarSyncEnvironment): number => {
  const instant = Date.parse(environment.settings.agentAvatarsUpdatedAt);
  return Number.isNaN(instant) ? Number.NEGATIVE_INFINITY : instant;
};

/**
 * The newest environment among those whose server advertises the avatar sync, and every older one it
 * should be copied to; `null` when they agree or none has ever changed its avatars.
 */
export function planAgentAvatarSync(environments: readonly AvatarSyncEnvironment[]) {
  const participants = environments
    .filter((environment) => environment.agentAvatarSyncVersion === 1)
    .map((environment) => ({ environment, instant: instantOf(environment) }));
  if (participants.length < 2) return null;
  const newest = participants.reduce((best, next) => (next.instant > best.instant ? next : best));
  if (newest.instant === Number.NEGATIVE_INFINITY) return null;
  const targets = participants
    .filter(({ instant }) => instant < newest.instant)
    .map(({ environment }) => environment);
  return targets.length === 0 ? null : { source: newest.environment, targets };
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, index) => byte === b[index]);

const bytesOf = async (image: Blob | null) =>
  image === null ? null : new Uint8Array(await image.arrayBuffer());

async function copyAvatars(
  source: AvatarSyncEnvironment,
  target: AvatarSyncEnvironment,
  ports: AvatarSyncPorts,
  sourceImage: (slot: AvatarSlot) => Promise<Uint8Array | null>,
) {
  for (const slot of SLOTS) {
    const stale = revisionOf(target.settings, slot);
    if (revisionOf(source.settings, slot) === "" && stale === "") continue;
    const wanted = revisionOf(source.settings, slot) === "" ? null : await sourceImage(slot);
    if (wanted === null) {
      if (stale !== "") await ports.remove(target.environmentId, slot);
      continue;
    }
    const current =
      stale === "" ? null : await bytesOf(await ports.image(target.environmentId, slot));
    if (current !== null && sameBytes(current, wanted)) continue;
    const { previewId } = await ports.upload(target.environmentId, slot, wanted);
    await ports.accept(target.environmentId, slot, previewId);
  }
  // Last, and with the source's stamp: accepting an image moved the target's stamp to now.
  await ports.updateSettings(target.environmentId, {
    agentAvatarStyle: source.settings.agentAvatarStyle,
    agentAvatarsUpdatedAt: source.settings.agentAvatarsUpdatedAt,
  });
}

/**
 * Keeps the avatar state the same on every connected environment, newest stamp wins. It runs on
 * each change `subscribe` reports, including the settings change a local avatar write causes on its
 * own environment, so that write reaches the others at once; it does nothing while the stamps agree.
 */
export function startAgentAvatarSync(deps: {
  readonly readEnvironments: () => readonly AvatarSyncEnvironment[];
  readonly subscribe: (listener: () => void) => () => void;
  readonly ports: AvatarSyncPorts;
}) {
  let running: Promise<void> | null = null;
  let again = false;
  let disposed = false;
  // A copy that failed is not retried until the source's stamp moves, so an error cannot loop.
  const failed = new Map<EnvironmentId, string>();

  const pass = async () => {
    const plan = planAgentAvatarSync(deps.readEnvironments());
    if (plan === null) return;
    const attempt = `${plan.source.environmentId}@${plan.source.settings.agentAvatarsUpdatedAt}`;
    const images = new Map<AvatarSlot, Promise<Uint8Array | null>>();
    const sourceImage = (slot: AvatarSlot) => {
      let image = images.get(slot);
      if (image === undefined) {
        image = deps.ports.image(plan.source.environmentId, slot).then(bytesOf);
        images.set(slot, image);
      }
      return image;
    };
    for (const target of plan.targets) {
      if (disposed) return;
      if (failed.get(target.environmentId) === attempt) continue;
      try {
        await copyAvatars(plan.source, target, deps.ports, sourceImage);
        failed.delete(target.environmentId);
      } catch (error) {
        failed.set(target.environmentId, attempt);
        console.error("[AGENT_AVATARS] Sync failed", safeErrorLogAttributes(error));
      }
    }
  };

  const run = async () => {
    do {
      again = false;
      await pass();
    } while (again && !disposed);
  };

  const sync = () => {
    if (disposed) return;
    if (running !== null) {
      again = true;
      return;
    }
    // Held before the first pass starts: a copy can report a change synchronously.
    let release = () => {};
    running = new Promise<void>((resolve) => {
      release = resolve;
    });
    void run().finally(() => {
      running = null;
      release();
      // A change can land after the last pass and before this settles.
      if (again) sync();
    });
  };

  const unsubscribe = deps.subscribe(sync);
  sync();
  return {
    sync,
    /** Resolves once no pass is running; for tests and callers that need the copies done. */
    settled: async () => {
      while (running !== null) await running;
    },
    dispose: () => {
      disposed = true;
      unsubscribe();
    },
  };
}
