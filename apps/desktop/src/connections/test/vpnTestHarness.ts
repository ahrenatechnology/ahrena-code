// A fake privileged helper and the ports around it, so the VPN module runs without macOS.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopVpnHelperStatus,
  EnvironmentId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as DesktopConfig from "../../app/DesktopConfig.ts";
import * as DesktopConnectionCatalogStore from "../../app/DesktopConnectionCatalogStore.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as AwsVpnClientProfiles from "../AwsVpnClientProfiles.ts";
import * as DesktopVpn from "../DesktopVpn.ts";
import type { AwsVpnClientCandidate } from "../AwsVpnClientProfiles.ts";
import { VpnHelperClient } from "../VpnHelperClient.ts";
import type { HelperRequest } from "../VpnHelperProtocol.ts";
import { VpnProfileStore, type VpnStoredDocument } from "../VpnProfileStore.ts";
import * as VpnPorts from "../VpnPorts.ts";
import { VpnConfirmations, VpnProfileFiles } from "../VpnProfileDialogs.ts";
import {
  idleReport,
  makeDetectorFake,
  makeDialogControl,
  makeDialogFakes,
  makeHelperFake,
  makeStoreFake,
  type DialogControl,
  type HelperControl,
} from "./vpnFakes.ts";

export { VALID_PROFILE, idleReport } from "./vpnFakes.ts";

export interface HarnessOptions {
  readonly enabled?: boolean;
  readonly platform?: NodeJS.Platform;
  readonly helperStatus?: DesktopVpnHelperStatus;
  readonly federated?: Layer.Layer<VpnPorts.VpnFederatedSignIn>;
  readonly storedDocument?: VpnStoredDocument;
  readonly saveFails?: boolean;
  readonly detected?: ReadonlyArray<AwsVpnClientCandidate>;
  readonly appVersion?: string;
}

/** What a test turns to steer the fakes: the helper's report, the dialogs, the tunnel addresses. */
export interface HarnessControl extends DialogControl, HelperControl {
  addresses: Set<string>;
  helperStatus: DesktopVpnHelperStatus;
  settingsOpened: number;
  /** How many times the app unregistered the helper and registered it again. */
  reregistered: number;
}

export interface VpnHarness {
  readonly layer: Layer.Layer<DesktopVpn.DesktopVpn>;
  /** Every request the app sent to the fake helper, in order. */
  readonly requests: HelperRequest[];
  /** Every document the fake store was asked to keep, in order. */
  readonly saved: VpnStoredDocument[];
  readonly control: HarnessControl;
}

export function makeHarness(options: HarnessOptions = {}): VpnHarness {
  const control: HarnessControl = {
    ...makeDialogControl(),
    report: idleReport,
    unreachable: false,
    addresses: new Set<string>(),
    helperStatus: options.helperStatus ?? "approved",
    settingsOpened: 0,
    reregistered: 0,
  };
  const { helper: helperService, requests } = makeHelperFake(control);
  const helper = Layer.succeed(VpnHelperClient, helperService);
  const { store: storeService, saved } = makeStoreFake(options);
  const store = Layer.succeed(VpnProfileStore, storeService);
  const fakes = makeDialogFakes(control);
  const dialogs = Layer.mergeAll(
    Layer.succeed(VpnProfileFiles, fakes.files),
    Layer.succeed(VpnConfirmations, fakes.confirmations),
  );
  const ports = Layer.mergeAll(
    dialogs,
    Layer.succeed(AwsVpnClientProfiles.AwsVpnClientProfiles, makeDetectorFake(options.detected)),
    Layer.succeed(VpnPorts.VpnTunnelProbe, { addresses: Effect.sync(() => control.addresses) }),
    options.federated ?? VpnPorts.federatedUnavailableLayer,
    Layer.succeed(VpnPorts.VpnHelperRegistration, {
      status: Effect.sync(() => control.helperStatus),
      register: Effect.sync(() => control.helperStatus),
      reregister: Effect.sync(() => {
        control.reregistered += 1;
        return control.helperStatus;
      }),
      openSettings: Effect.sync(() => {
        control.settingsOpened += 1;
      }),
    }),
  );
  const environment = Layer.mergeAll(
    Layer.succeed(HostProcess.Platform, options.platform ?? "darwin"),
    Layer.mock(ElectronApp.ElectronApp, { whenReady: Effect.void }),
    DesktopEnvironment.layer({
      dirname: "/repo/apps/desktop/src",
      homeDirectory: "/missing/home",
      platform: options.platform ?? "darwin",
      processArch: "arm64",
      appVersion: options.appVersion ?? idleReport.version ?? "",
      appPath: "/repo",
      isPackaged: true,
      resourcesPath: "/missing/resources",
      runningUnderArm64Translation: false,
    }).pipe(
      Layer.provide(
        Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, DesktopConfig.layerTest({})),
      ),
      Layer.orDie,
    ),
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
