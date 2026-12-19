// A fake privileged helper and the ports around it, so the VPN module runs without macOS.
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as DesktopConnectionCatalogStore from "../app/DesktopConnectionCatalogStore.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopVpn from "./DesktopVpn.ts";
import { VpnHelperClient, VpnHelperClientError } from "./VpnHelperClient.ts";
import type { HelperRequest, HelperStatusReport } from "./VpnHelperProtocol.ts";
import { VpnProfileStore, type VpnStoredDocument } from "./VpnProfileStore.ts";
import * as VpnPorts from "./VpnPorts.ts";
import { VpnConfirmations, VpnProfileFiles, type VpnPickedFile } from "./VpnProfileDialogs.ts";

export const VALID_PROFILE = [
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
};

export interface HarnessOptions {
  readonly enabled?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly helperStatus?: "approved" | "approval-pending" | "not-installed";
  readonly federated?: Layer.Layer<VpnPorts.VpnFederatedSignIn>;
  readonly storedDocument?: VpnStoredDocument;
  readonly saveFails?: boolean;
}

export function makeHarness(options: HarnessOptions = {}) {
  const requests: HelperRequest[] = [];
  const saved: VpnStoredDocument[] = [];
  const control = {
    report: idleReport as HelperStatusReport,
    unreachable: false,
    addresses: new Set<string>(),
    helperStatus: options.helperStatus ?? "approved",
    settingsOpened: 0,
    /** What the file picker returns next; `null` is a cancelled picker. */
    file: null as VpnPickedFile | null,
    /** The answers the native confirmations give, and each confirmation that was asked. */
    confirm: {
      importProfile: true,
      firstConnect: true,
      asked: [] as Array<{
        readonly kind: "import" | "first-connect";
        readonly name: string;
        readonly hosts: ReadonlyArray<string>;
      }>,
    },
  };
  const respond = (request: HelperRequest) => {
    requests.push(request);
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
  const helper = Layer.succeed(VpnHelperClient, {
    request: Effect.fn("VpnHelperClient.request")(function* (request) {
      if (control.unreachable) return yield* new VpnHelperClientError({ reason: "unreachable" });
      return respond(request);
    }),
  });
  let document: VpnStoredDocument | undefined = options.storedDocument;
  const store = Layer.succeed(VpnProfileStore, {
    load: Effect.sync(() => Option.fromUndefinedOr(document)),
    save: Effect.fn("VpnProfileStore.save")(function* (next) {
      if (options.saveFails) return yield* Effect.die("save failed");
      document = next;
      saved.push(next);
    }),
  });
  const dialogs = Layer.mergeAll(
    Layer.succeed(VpnProfileFiles, {
      pick: Effect.sync(() => Option.fromNullishOr(control.file)),
    }),
    Layer.succeed(VpnConfirmations, {
      importProfile: Effect.fn("VpnConfirmations.importProfile")(function* (input) {
        control.confirm.asked.push({ kind: "import", ...input });
        return control.confirm.importProfile;
      }),
      firstConnect: Effect.fn("VpnConfirmations.firstConnect")(function* (input) {
        control.confirm.asked.push({ kind: "first-connect", ...input });
        return control.confirm.firstConnect;
      }),
    }),
  );
  const ports = Layer.mergeAll(
    dialogs,
    Layer.succeed(VpnPorts.VpnTunnelProbe, { addresses: Effect.sync(() => control.addresses) }),
    options.federated ?? VpnPorts.federatedUnavailableLayer,
    Layer.succeed(VpnPorts.VpnHelperRegistration, {
      status: Effect.sync(() => control.helperStatus),
      register: Effect.sync(() => control.helperStatus),
      openSettings: Effect.sync(() => {
        control.settingsOpened += 1;
      }),
    }),
  );
  const environment = Layer.mergeAll(
    Layer.succeed(HostProcess.Platform, options.platform ?? "darwin"),
    Layer.mock(DesktopConnectionCatalogStore.DesktopConnectionCatalogStore, {
      get: Effect.succeedSome(
        JSON.stringify({ targets: [{ environmentId: "vpn-test", label: "Test environment" }] }),
      ),
    }),
    Layer.succeed(DesktopClientSettings.DesktopClientSettings, {
      get: Effect.succeedSome({
        ...DEFAULT_CLIENT_SETTINGS,
        localVpnIntegrationEnabled: options.enabled ?? true,
        localVpnEnvironmentBindings: [
          { environmentId: EnvironmentId.make("vpn-test"), profileName: "atlas" },
        ],
      }),
      set: Effect.fn("DesktopClientSettings.set")(function* () {}),
    }),
  );
  const layer = DesktopVpn.layer.pipe(
    Layer.provide(Layer.mergeAll(helper, store, ports, environment)),
  );
  return { layer, requests, saved, control };
}
