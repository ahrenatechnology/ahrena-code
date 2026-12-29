// Fakes of the ports around the VPN profiles and session, shared by the unit tests and the harness.
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { AwsVpnClientCandidate, AwsVpnClientProfiles } from "../AwsVpnClientProfiles.ts";
import { VpnHelperClient, VpnHelperClientError } from "../VpnHelperClient.ts";
import type { HelperRequest, HelperStatusReport } from "../VpnHelperProtocol.ts";
import {
  VpnProfileStoreError,
  type VpnProfileStore,
  type VpnStoredDocument,
  type VpnStoredProfile,
} from "../VpnProfileStore.ts";
import type {
  VpnConfirmations,
  VpnConfirmationInput,
  VpnPickedFile,
  VpnProfileFiles,
} from "../VpnProfileDialogs.ts";

export const VALID_PROFILE: string = [
  "client",
  "dev tun",
  "remote vpn.example.com 1194",
  "<ca>",
  "-----BEGIN CERTIFICATE-----",
  "AAAA",
  "-----END CERTIFICATE-----",
  "</ca>",
].join("\n");

export const idleReport: HelperStatusReport = {
  type: "status",
  state: "idle",
  prompt: null,
  failure: null,
  failure_detail: null,
  federated: false,
  version: "0.14.0",
};

/** A profile as the store keeps it, before the person has connected or stored credentials. */
export function storedProfile(overrides: Partial<VpnStoredProfile> = {}): VpnStoredProfile {
  return {
    id: "atlas",
    name: "atlas",
    fileName: "atlas.ovpn",
    importedAt: "2026-01-01T00:00:00.000Z",
    federated: false,
    needsCredentials: true,
    hostsConfirmedAt: null,
    credentials: "ask",
    profile: Redacted.make(`${VALID_PROFILE}\nauth-user-pass`),
    secrets: null,
    ...overrides,
  };
}

export interface ConfirmationAsked extends VpnConfirmationInput {
  readonly kind: "import" | "first-connect";
}

export interface DialogControl {
  /** What the file picker returns next; `null` is a cancelled picker. */
  file: VpnPickedFile | null;
  /** The answers the native confirmations give, and each confirmation that was asked. */
  readonly confirm: {
    importProfile: boolean;
    firstConnect: boolean;
    readonly asked: ConfirmationAsked[];
  };
}

export function makeDialogControl(): DialogControl {
  return { file: null, confirm: { importProfile: true, firstConnect: true, asked: [] } };
}

export interface DialogFakes {
  readonly files: VpnProfileFiles["Service"];
  readonly confirmations: VpnConfirmations["Service"];
}

export function makeDialogFakes(control: DialogControl): DialogFakes {
  return {
    files: { pick: Effect.sync(() => Option.fromNullishOr(control.file)) },
    confirmations: {
      importProfile: (input) =>
        Effect.sync(() => {
          control.confirm.asked.push({ kind: "import", ...input });
          return control.confirm.importProfile;
        }),
      firstConnect: (input) =>
        Effect.sync(() => {
          control.confirm.asked.push({ kind: "first-connect", ...input });
          return control.confirm.firstConnect;
        }),
    },
  };
}

export interface StoreFake {
  readonly store: VpnProfileStore["Service"];
  /** Every document the store was asked to keep, in order. */
  readonly saved: VpnStoredDocument[];
}

export function makeStoreFake(
  options: {
    readonly storedDocument?: VpnStoredDocument;
    readonly saveFails?: boolean;
    readonly loadFails?: boolean;
  } = {},
): StoreFake {
  const saved: VpnStoredDocument[] = [];
  let document: VpnStoredDocument | undefined = options.storedDocument;
  return {
    saved,
    store: {
      load: options.loadFails
        ? Effect.fail(new VpnProfileStoreError({ reason: "unavailable" }))
        : Effect.sync(() => Option.fromUndefinedOr(document)),
      save: (next) =>
        options.saveFails
          ? Effect.die("save failed")
          : Effect.sync(() => {
              document = next;
              saved.push(next);
            }),
    },
  };
}

export interface HelperControl {
  report: HelperStatusReport;
  unreachable: boolean;
  /** Request types the helper cannot be reached for, while the rest go through. */
  unreachableOn?: ReadonlyArray<HelperRequest["type"]>;
  /** Request types the helper refuses, with the code it gives. */
  errorOn?: Partial<Record<HelperRequest["type"], string>>;
}

export interface HelperFake {
  readonly helper: VpnHelperClient["Service"];
  /** Every request the app sent, in order. */
  readonly requests: HelperRequest[];
}

export function makeHelperFake(control: HelperControl): HelperFake {
  const requests: HelperRequest[] = [];
  const respond = (request: HelperRequest) => {
    requests.push(request);
    const refusal = control.errorOn?.[request.type];
    if (refusal !== undefined) {
      return { type: "error" as const, code: refusal, message: "refused for the test" };
    }
    if (request.type === "start") {
      control.report = { ...idleReport, state: "starting" };
      return { type: "ok" as const };
    }
    if (request.type === "stop") {
      control.report = { ...control.report, state: "stopping", prompt: null };
      return { type: "ok" as const };
    }
    if (request.type === "answer") {
      control.report = { ...control.report, state: "connecting", prompt: null };
      return { type: "ok" as const };
    }
    return control.report;
  };
  return {
    requests,
    helper: {
      request: (request) =>
        control.unreachable || control.unreachableOn?.includes(request.type)
          ? Effect.fail(new VpnHelperClientError({ reason: "unreachable" }))
          : Effect.sync(() => respond(request)),
    },
  };
}

/** A detector that says it has started, then waits until the test lets it finish. */
export interface DetectorHold {
  readonly started: Deferred.Deferred<void>;
  readonly release: Deferred.Deferred<void>;
}

export const makeDetectorHold = (): DetectorHold => ({
  started: Deferred.makeUnsafe<void>(),
  release: Deferred.makeUnsafe<void>(),
});

/** What AWS VPN Client holds, as the detector hands it over. */
export function makeDetectorFake(
  candidates: ReadonlyArray<AwsVpnClientCandidate> = [],
  hold?: DetectorHold,
): AwsVpnClientProfiles["Service"] {
  if (hold === undefined) return { detect: Effect.succeed(candidates) };
  return {
    detect: Deferred.succeed(hold.started, undefined).pipe(
      Effect.andThen(Deferred.await(hold.release)),
      Effect.as(candidates),
    ),
  };
}
