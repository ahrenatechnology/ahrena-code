// The profiles and the session built over fakes, so a unit test drives them without DesktopVpn.
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import type { DesktopVpnHelperStatus } from "@t3tools/contracts";
import type { AwsVpnClientCandidate } from "../AwsVpnClientProfiles.ts";
import { makeMemory, type VpnMemory } from "../VpnMemory.ts";
import { makeProfiles, type VpnProfiles } from "../VpnProfiles.ts";
import { makeSession, type VpnSession } from "../VpnSession.ts";
import type { HelperRequest } from "../VpnHelperProtocol.ts";
import type { VpnStoredDocument } from "../VpnProfileStore.ts";
import * as VpnPorts from "../VpnPorts.ts";
import {
  idleReport,
  makeDetectorFake,
  makeDialogControl,
  makeDialogFakes,
  makeHelperFake,
  makeStoreFake,
  type DetectorHold,
  type DialogControl,
  type HelperControl,
} from "./vpnFakes.ts";

export interface ProfilesFixtureOptions {
  readonly storedDocument?: VpnStoredDocument;
  readonly saveFails?: boolean;
  readonly loadFails?: boolean;
  /** What AWS VPN Client lists on this machine. */
  readonly detected?: ReadonlyArray<AwsVpnClientCandidate>;
  /** Holds the detector until the test releases it. */
  readonly detectorHold?: DetectorHold;
}

export interface ProfilesFixture {
  readonly memory: VpnMemory;
  readonly profiles: VpnProfiles;
  /** Every document the fake store was asked to keep, in order. */
  readonly saved: VpnStoredDocument[];
  readonly dialogs: DialogControl;
}

export function makeProfilesFixture(options: ProfilesFixtureOptions = {}): ProfilesFixture {
  const memory = makeMemory();
  const dialogs = makeDialogControl();
  const { files, confirmations } = makeDialogFakes(dialogs);
  const { store, saved } = makeStoreFake(options);
  return {
    memory,
    dialogs,
    saved,
    profiles: makeProfiles({
      memory,
      store,
      files,
      confirmations,
      detector: makeDetectorFake(options.detected, options.detectorHold),
    }),
  };
}

export interface SessionFixtureOptions extends ProfilesFixtureOptions {
  readonly helperStatus?: DesktopVpnHelperStatus;
  /** The browser sign-in; by default one that is never available. */
  readonly federated?: VpnPorts.VpnFederatedSignIn["Service"];
  /** The addresses on the tunnel interfaces; none by default. */
  readonly addresses?: ReadonlySet<string>;
}

export interface SessionFixture extends ProfilesFixture {
  readonly session: VpnSession;
  /** Steers the fake helper: the report it gives next, and whether it can be reached. */
  readonly helper: HelperControl;
  /** Every request the session sent to the fake helper, in order. */
  readonly requests: HelperRequest[];
}

export function makeSessionFixture(
  options: SessionFixtureOptions = {},
): Effect.Effect<SessionFixture, never, Scope.Scope> {
  return Effect.gen(function* () {
    const memory = makeMemory();
    const dialogs = makeDialogControl();
    const { files, confirmations } = makeDialogFakes(dialogs);
    const { store, saved } = makeStoreFake(options);
    const profiles = makeProfiles({
      memory,
      store,
      files,
      confirmations,
      detector: makeDetectorFake(options.detected, options.detectorHold),
    });
    const helper: HelperControl = { report: idleReport, unreachable: false };
    const fake = makeHelperFake(helper);
    const status: DesktopVpnHelperStatus = options.helperStatus ?? "approved";
    const session = makeSession({
      memory,
      profiles,
      helper: fake.helper,
      probe: { addresses: Effect.succeed(options.addresses ?? new Set<string>()) },
      federated: options.federated ?? {
        run: () => Effect.fail(new VpnPorts.VpnFederatedSignInError({ reason: "unavailable" })),
      },
      registration: {
        status: Effect.succeed(status),
        register: Effect.succeed(status),
        reregister: Effect.succeed(status),
        openSettings: Effect.void,
      },
      confirmations,
      appVersion: idleReport.version ?? "",
      mutex: yield* Semaphore.make(1),
      emit: Effect.void,
      scope: yield* Effect.scope,
    });
    const fixture: SessionFixture = {
      memory,
      profiles,
      saved,
      dialogs,
      session,
      helper,
      requests: fake.requests,
    };
    return fixture;
  });
}
