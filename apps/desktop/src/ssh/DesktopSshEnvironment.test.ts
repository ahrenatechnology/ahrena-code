// oxlint-disable effecttsgo/node-builtin-import -- the ssh config is read from a real file in a temporary home, never the person's own
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type {
  DesktopAwsState,
  DesktopSshEnvironmentBootstrap,
  DesktopSshEnvironmentTarget,
} from "@t3tools/contracts";
import * as NetService from "@t3tools/shared/Net";
import { SshCommandError } from "@t3tools/ssh/errors";
import * as SshTunnel from "@t3tools/ssh/tunnel";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { DesktopAwsCloud } from "../cloud/DesktopAwsCloud.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import * as DesktopSshEnvironment from "./DesktopSshEnvironment.ts";
import * as DesktopSshPasswordPrompts from "./DesktopSshPasswordPrompts.ts";

const PROFILE = "ahrena-workstation";
const SSH_CONFIG = [
  "Host ssm-box",
  "  HostName mi-0123456789abcdef0",
  `  ProxyCommand ~/.ssh/ssm-proxy.sh %h %p ${PROFILE} us-east-1`,
  "Host plain-box",
  "  HostName box.example.test",
  "",
].join("\n");

const target = (alias: string): DesktopSshEnvironmentTarget => ({
  alias,
  hostname: alias,
  username: null,
  port: null,
});

const BANNER_TIMEOUT = "Connection timed out during banner exchange";

const awsState = (status: "valid" | "expired"): DesktopAwsState => ({
  status: "idle",
  sessions: [
    {
      id: PROFILE,
      setup: { startUrl: "https://example.test/start", region: "us-east-1" },
      status,
      expiresAt: null,
      profiles: [],
      activeProfile: null,
      problem: null,
    },
  ],
  outOfScope: [],
  flow: null,
  problem: null,
});

function setup(options: {
  readonly session: "valid" | "expired";
  /** What each sign-in comes to, in order; the last one repeats. */
  readonly signIns?: ReadonlyArray<"valid" | "failed">;
  /** The button each dialog gets, in order: 0 is Entrar, 1 is Cancelar. */
  readonly answers?: ReadonlyArray<number>;
}) {
  const home = NodeFS.mkdtempSync(
    NodePath.join(process.env.TMPDIR ?? NodeOS.tmpdir(), "ssh-environment-"),
  );
  NodeFS.mkdirSync(NodePath.join(home, ".ssh"));
  NodeFS.writeFileSync(NodePath.join(home, ".ssh", "config"), SSH_CONFIG);

  let aws = awsState(options.session);
  let signedIn = options.session === "valid";
  const events: string[] = [];
  const signIns = [...(options.signIns ?? ["valid"])];
  const answers = [...(options.answers ?? [])];

  const cloud = Layer.succeed(
    DesktopAwsCloud,
    DesktopAwsCloud.of({
      getState: Effect.sync(() => aws),
      refresh: Effect.sync(() => aws),
      configure: Effect.void,
      subscribe: () => Effect.void,
      profileOf: () => Effect.succeed({ name: PROFILE, region: "us-east-1" }),
      control: (action) =>
        Effect.sync(() => {
          if (action.action === "sign-in") {
            events.push(`sign-in:${action.sessionId}`);
            const outcome = signIns.length > 1 ? signIns.shift() : signIns[0];
            if (outcome === "valid") {
              aws = awsState("valid");
              signedIn = true;
            }
          }
          return aws;
        }),
    }),
  );
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- only the message box is asked of the dialog service
  const dialog = Layer.mock(ElectronDialog.ElectronDialog, {
    showMessageBox: (messageBox) =>
      Effect.sync(() => {
        events.push(`dialog:${messageBox.buttons?.join("|")}`);
        return { response: answers.shift() ?? 1, checkboxChecked: false };
      }),
  });
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the manager stands for ssh: it times out at the banner unless the AWS session was signed in first
  const manager = Layer.mock(SshTunnel.SshEnvironmentManager, {
    markTunnelsUnverified: Effect.void,
    ensureEnvironment: (requested) =>
      Effect.suspend(() => {
        events.push(`ssh:${requested.alias}`);
        return signedIn || requested.alias === "plain-box"
          ? Effect.succeed({
              target: requested,
              httpBaseUrl: "http://127.0.0.1:1",
              wsBaseUrl: "ws://127.0.0.1:1",
              pairingToken: null,
            } satisfies DesktopSshEnvironmentBootstrap)
          : Effect.fail(
              new SshCommandError({
                message: BANNER_TIMEOUT,
                command: ["ssh"],
                exitCode: 255,
                stderr: BANNER_TIMEOUT,
              }),
            );
      }),
  });
  const layer = Layer.effect(
    DesktopSshEnvironment.DesktopSshEnvironment,
    DesktopSshEnvironment.make,
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        cloud,
        dialog,
        manager,
        NodeServices.layer,
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the services the manager would use; the manager is a double
        Layer.mock(DesktopSshPasswordPrompts.DesktopSshPasswordPrompts, {}),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the power monitor only registers a resume listener
        Layer.mock(ElectronPowerMonitor.ElectronPowerMonitor, { onSimpleEvent: () => Effect.void }),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- never used: the manager is a double
        Layer.mock(Digest.Digest, {}),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- never used: the manager is a double
        Layer.mock(SecureRandom.SecureRandom, {}),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(() => Effect.die("never used: the manager is a double")),
        ),
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- never used: the manager is a double
        Layer.mock(NetService.NetService, {}),
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          homeDirectory: home,
        } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]), // The service has dozens of members and the SSH service reads only the home directory.
      ),
    ),
  );
  return { layer, events };
}

const ensure = (alias: string) =>
  Effect.gen(function* () {
    const ssh = yield* DesktopSshEnvironment.DesktopSshEnvironment;
    return yield* ssh.ensureEnvironment(target(alias)).pipe(Effect.result);
  });

describe("DesktopSshEnvironment.ensureEnvironment through an SSM ProxyCommand", () => {
  it.effect(
    "#548/AC-1 signs in to the ProxyCommand's AWS profile before ssh when its session expired",
    () => {
      const fixture = setup({ session: "expired" });
      return ensure("ssm-box").pipe(
        Effect.provide(fixture.layer),
        Effect.map((result) => {
          assert.strictEqual(result._tag, "Success");
          assert.deepStrictEqual(fixture.events, [`sign-in:${PROFILE}`, "ssh:ssm-box"]);
        }),
      );
    },
  );

  it.effect("#548/AC-1 leaves a host that is not SSM-proxied, or a valid session, alone", () => {
    const expiredButPlain = setup({ session: "expired" });
    const validAndSsm = setup({ session: "valid" });
    return Effect.gen(function* () {
      assert.strictEqual(
        (yield* ensure("plain-box").pipe(Effect.provide(expiredButPlain.layer)))._tag,
        "Success",
      );
      assert.deepStrictEqual(expiredButPlain.events, ["ssh:plain-box"]);
      assert.strictEqual(
        (yield* ensure("ssm-box").pipe(Effect.provide(validAndSsm.layer)))._tag,
        "Success",
      );
      assert.deepStrictEqual(validAndSsm.events, ["ssh:ssm-box"]);
    });
  });

  it.effect(
    "#548/AC-2 offers Entrar when the sign-in fails, and signs in again before it connects",
    () => {
      const fixture = setup({ session: "expired", signIns: ["failed", "valid"], answers: [0] });
      return ensure("ssm-box").pipe(
        Effect.provide(fixture.layer),
        Effect.map((result) => {
          assert.strictEqual(result._tag, "Success");
          assert.deepStrictEqual(fixture.events, [
            `sign-in:${PROFILE}`,
            "dialog:Sign in|Cancel",
            `sign-in:${PROFILE}`,
            "ssh:ssm-box",
          ]);
        }),
      );
    },
  );

  it.effect(
    "#548/AC-2 fails with an expired-session error naming the profile when the person cancels, and never runs ssh",
    () => {
      const fixture = setup({ session: "expired", signIns: ["failed"], answers: [1] });
      return ensure("ssm-box").pipe(
        Effect.provide(fixture.layer),
        Effect.map((result) => {
          assert.strictEqual(result._tag, "Failure");
          if (result._tag !== "Failure") return;
          assert.strictEqual(result.failure._tag, "DesktopSshAwsSessionExpiredError");
          assert.include(result.failure.message, PROFILE);
          assert.notInclude(result.failure.message, BANNER_TIMEOUT);
          assert.notInclude(fixture.events, "ssh:ssm-box");
        }),
      );
    },
  );
});
