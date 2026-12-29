import * as NodePath from "@effect/platform-node/NodePath";
import { assert, it } from "@effect/vitest";
import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsAction,
  type DesktopAwsState,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import {
  AwsCli,
  type AwsCliInfo,
  type AwsDeviceCode,
  type AwsLoginOutcome,
  type AwsProbe,
} from "./AwsCli.ts";
import { ssoCacheFileName } from "./AwsSsoCache.ts";
import * as DesktopAwsCloud from "./DesktopAwsCloud.ts";

const ACCESS_TOKEN = "access-token-value-1234567890";
const HOME = "/home/ada";
const STATE_DIR = "/home/ada/.ahrena/userdata";
const CONFIG = [
  "[sso-session barte]",
  "sso_start_url = https://barte.awsapps.com/start",
  "sso_region = us-east-2",
  "[profile barte-admin]",
  "sso_session = barte",
  "sso_account_id = 111111111111",
  "sso_role_name = Admin",
  "region = us-east-1",
  "[profile barte-dev]",
  "sso_session = barte",
  "sso_account_id = 222222222222",
  "sso_role_name = ReadOnly",
  "[sso-session corp]",
  "sso_start_url = https://corp.awsapps.com/start",
  "sso_region = eu-west-1",
  "[profile corp-ops]",
  "sso_session = corp",
  "sso_account_id = 333333333333",
  "sso_role_name = Ops",
  "[profile static-keys]",
  "aws_access_key_id = AKIAEXAMPLE",
].join("\n");
const SIGNIN_URI =
  "https://us-east-2.signin.aws/platform/authorize?request_uri=TEST&identitystore_id=d-0000000000";

const cacheFileOf = (name: string) =>
  `${HOME}/.aws/sso/cache/${ssoCacheFileName({ kind: "sso-session", name, startUrl: "" })}`;

interface Options {
  readonly enabled?: boolean;
  readonly config?: string;
  readonly env?: Record<string, string>;
  readonly cli?: AwsCliInfo;
  readonly probes?: Record<string, AwsProbe["result"]>;
  readonly probeWith?: (
    profile: string,
    call: number,
  ) => Effect.Effect<AwsProbe["result"]> | undefined;
  readonly cache?: Record<string, string>;
  readonly login?: (
    target: string,
    onDeviceCode: (code: AwsDeviceCode) => Effect.Effect<void>,
  ) => Effect.Effect<AwsLoginOutcome>;
  readonly removeFails?: PlatformError.SystemErrorTag;
}

function setup(options: Options = {}) {
  let enabled = options.enabled ?? true;
  let config = options.config ?? CONFIG;
  const probes: Record<string, AwsProbe["result"]> = { ...options.probes };
  const cache: Record<string, string> = { ...options.cache };
  const probed: string[] = [];
  const calls: Record<string, number> = {};
  const logins: Array<{ name: string; deviceCode: boolean }> = [];
  const opened: string[] = [];
  const logs: string[] = [];
  const reads: string[] = [];
  const removed: string[] = [];
  let pendingEvents: FileSystem.WatchEvent[] = [];
  let sink: ((event: FileSystem.WatchEvent) => void) | null = null;
  const emit = (event: FileSystem.WatchEvent) => {
    if (sink === null) pendingEvents.push(event);
    else sink(event);
  };
  const cli = Layer.succeed(
    AwsCli,
    AwsCli.of({
      detect: Effect.succeed(options.cli ?? { state: "ready", deviceCode: true }),
      probe: (profile) =>
        Effect.suspend(() => {
          probed.push(profile);
          calls[profile] = (calls[profile] ?? 0) + 1;
          const own = options.probeWith?.(profile, calls[profile]);
          return (own ?? Effect.sync(() => probes[profile] ?? "unknown")).pipe(
            Effect.map((result) => ({ result, accountId: null }) as AwsProbe),
          );
        }),
      login: (input) =>
        Effect.suspend(() => {
          logins.push({ name: input.target.name, deviceCode: input.deviceCode });
          return (
            options.login?.(input.target.name, input.onDeviceCode) ??
            Effect.sync(() => {
              probes["barte-admin"] = "ok";
              return "succeeded" as const;
            })
          );
        }),
    }),
  );
  const notFound = PlatformError.systemError({
    _tag: "NotFound",
    module: "FileSystem",
    method: "read",
  });
  const configPath = options.env?.AWS_CONFIG_FILE ?? `${HOME}/.aws/config`;
  const fileSystem = FileSystem.layerNoop({
    readFileString: (path) => {
      reads.push(path);
      if (path === configPath) return Effect.succeed(config);
      const hit = Object.entries(cache).find(([name]) => cacheFileOf(name) === path);
      return hit === undefined ? Effect.fail(notFound) : Effect.succeed(hit[1]);
    },
    stat: (path) => {
      const hit = Object.entries(cache).find(([name]) => cacheFileOf(name) === path);
      return hit === undefined
        ? Effect.fail(notFound)
        : Effect.succeed({ size: ByteSize.bytes(hit[1].length) } as FileSystem.File.Info);
    },
    remove: (path, removeOptions) => {
      removed.push(`${path}|force=${removeOptions?.force === true}`);
      return options.removeFails === undefined
        ? Effect.void
        : Effect.fail(
            PlatformError.systemError({
              _tag: options.removeFails,
              module: "FileSystem",
              method: "remove",
              description: `could not remove ${ACCESS_TOKEN}`,
            }),
          );
    },
    watch: () =>
      Stream.callback<FileSystem.WatchEvent>((queue) =>
        Effect.sync(() => {
          sink = (event) => void Queue.offerUnsafe(queue, event);
          for (const event of pendingEvents) sink(event);
          pendingEvents = [];
        }),
      ),
  });
  const shell = Layer.mock(ElectronShell.ElectronShell)({
    openExternal: (url) => Effect.sync(() => (opened.push(String(url)), true)),
  });
  const logger = Logger.layer([
    Logger.make((entry) => {
      logs.push(JSON.stringify(entry.message) + JSON.stringify(entry.cause ?? ""));
    }),
  ]);
  const layer = DesktopAwsCloud.layerWithEnv(() => options.env ?? {}).pipe(
    Layer.provide(
      Layer.mergeAll(
        cli,
        shell,
        fileSystem,
        NodePath.layerPosix,
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          homeDirectory: HOME,
          stateDir: STATE_DIR,
        } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]), // The service has dozens of members and the cloud service reads only the home and state directories.
        Layer.mock(DesktopClientSettings.DesktopClientSettings, {
          get: Effect.sync(() =>
            Option.some({ ...DEFAULT_CLIENT_SETTINGS, cloudConnectionsEnabled: enabled }),
          ),
        }),
      ),
    ),
    Layer.provideMerge(logger),
  );
  return {
    layer,
    probed,
    logins,
    opened,
    logs,
    reads,
    removed,
    probes,
    cache,
    emit,
    setConfig: (text: string) => {
      config = text;
    },
    setEnabled: (value: boolean) => {
      enabled = value;
    },
  };
}

const entry = (state: DesktopAwsState, id: string) => state.sessions.find((s) => s.id === id);
const withCloud = <A, E>(
  fixture: ReturnType<typeof setup>,
  body: (cloud: DesktopAwsCloud.DesktopAwsCloud["Service"]) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    return yield* body(yield* DesktopAwsCloud.DesktopAwsCloud);
  }).pipe(Effect.provide(fixture.layer));

const waitFor = (
  cloud: DesktopAwsCloud.DesktopAwsCloud["Service"],
  predicate: (state: DesktopAwsState) => boolean,
) =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<DesktopAwsState>();
    yield* cloud.subscribe((state) =>
      predicate(state) ? Deferred.succeed(reached, state).pipe(Effect.asVoid) : Effect.void,
    );
    const current = yield* cloud.getState;
    return predicate(current) ? current : yield* Deferred.await(reached);
  });

const control = (cloud: DesktopAwsCloud.DesktopAwsCloud["Service"], action: DesktopAwsAction) =>
  cloud.control(action);

it.effect("#518/AC-1 lists the sessions of the AWS config on open, with no import step", () => {
  const fixture = setup({ probes: { "barte-admin": "ok", "corp-ops": "unknown" } });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      const state = yield* cloud.getState;
      assert.deepStrictEqual(
        state.sessions.map((s) => [s.id, s.setup.region, s.profiles.map((p) => p.name)]),
        [
          ["barte", "us-east-2", ["barte-admin", "barte-dev"]],
          ["corp", "eu-west-1", ["corp-ops"]],
        ],
      );
      assert.deepStrictEqual(state.outOfScope, ["static-keys"]);
      assert.strictEqual(state.status, "idle");
    }),
  );
});

it.effect("#518/AC-1 reads the file AWS_CONFIG_FILE names", () => {
  const fixture = setup({ env: { AWS_CONFIG_FILE: "/work/aws.conf" } });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      const state = yield* cloud.getState;
      assert.strictEqual(state.sessions.length, 2);
      assert.include(fixture.reads, "/work/aws.conf");
      assert.notInclude(fixture.reads, `${HOME}/.aws/config`);
    }),
  );
});

it.effect("#518/AC-1 follows the config file when it changes", () => {
  const fixture = setup();
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      assert.strictEqual((yield* cloud.getState).sessions.length, 2);
      fixture.setConfig(
        "[sso-session late]\nsso_start_url = https://late.awsapps.com/start\nsso_region = us-east-1\n[profile late-a]\nsso_session = late\nsso_account_id = 444444444444\nsso_role_name = Admin",
      );
      const seen = yield* Effect.forkChild(
        waitFor(cloud, (state) => entry(state, "late") !== undefined),
      );
      fixture.emit({ _tag: "Update", path: `${HOME}/.aws/config` });
      yield* TestClock.adjust("300 millis");
      assert.deepStrictEqual(
        (yield* Fiber.join(seen)).sessions.map((s) => s.id),
        ["late"],
      );
    }),
  );
});

it.effect("#518/AC-2 shows a session the terminal signed in as valid, without any login", () => {
  const fixture = setup({
    probes: { "barte-admin": "ok" },
    cache: { barte: `{"accessToken":"${ACCESS_TOKEN}","expiresAt":"2026-12-20T10:00:00Z"}` },
  });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      const barte = entry(yield* cloud.getState, "barte");
      assert.strictEqual(barte?.status, "valid");
      assert.strictEqual(barte?.expiresAt, "2026-12-20T10:00:00.000Z");
      assert.deepStrictEqual(barte?.activeProfile, {
        accountId: "111111111111",
        roleName: "Admin",
      });
      assert.deepStrictEqual(fixture.logins, []);
      assert.deepStrictEqual(fixture.probed, ["barte-admin", "corp-ops"]);
    }),
  );
});

it.effect("#518/AC-2 tells expired from never from unreachable", () => {
  const fixture = setup({
    probes: { "barte-admin": "expired", "corp-ops": "unknown" },
    cache: { barte: '{"expiresAt":"2020-01-01T00:00:00Z"}' },
  });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      const state = yield* cloud.getState;
      assert.strictEqual(entry(state, "barte")?.status, "expired");
      assert.strictEqual(entry(state, "corp")?.status, "signed-out");
      assert.strictEqual(entry(state, "corp")?.problem, "unreachable");
      fixture.probes["corp-ops"] = "expired";
      const again = yield* control(cloud, { action: "import" });
      assert.strictEqual(entry(again, "corp")?.status, "signed-out");
      assert.strictEqual(entry(again, "corp")?.problem, null);
    }),
  );
});

it.effect("#771/AC-5 dates the probe that found a sign-in working, and no other reading", () => {
  const fixture = setup({ probes: { "barte-admin": "ok", "corp-ops": "unknown" } });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      yield* TestClock.adjust("1 minute");
      const state = yield* cloud.getState;
      assert.strictEqual(entry(state, "barte")?.verifiedAt, "1970-01-01T00:01:00.000Z");
      assert.strictEqual(entry(state, "corp")?.verifiedAt, undefined);
    }),
  );
});

it.effect("#518/AC-2 probes a session at most every five minutes", () => {
  const fixture = setup({ probes: { "barte-admin": "ok", "corp-ops": "ok" } });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      yield* cloud.getState;
      yield* cloud.refresh;
      assert.strictEqual(fixture.probed.length, 2);
      yield* TestClock.adjust("4 minutes");
      yield* cloud.refresh;
      assert.strictEqual(fixture.probed.length, 2);
      yield* TestClock.adjust("2 minutes");
      yield* cloud.refresh;
      assert.strictEqual(fixture.probed.length, 4);
      yield* control(cloud, { action: "import" });
      assert.strictEqual(fixture.probed.length, 6);
    }),
  );
});

it.effect(
  "#548/AC-4 probes again once the cached token's expiry has passed, and never shows an ended session as valid",
  () => {
    const fixture = setup({
      probes: { "barte-admin": "ok", "corp-ops": "ok" },
      // The test clock starts at the epoch: the barte token ends one minute in, corp's has no known end.
      cache: { barte: '{"expiresAt":"1970-01-01T00:01:00Z"}' },
    });
    return withCloud(fixture, (cloud) =>
      Effect.gen(function* () {
        const first = yield* cloud.getState;
        assert.strictEqual(entry(first, "barte")?.status, "valid");
        assert.strictEqual(fixture.probed.length, 2);
        yield* TestClock.adjust("2 minutes");
        fixture.probes["barte-admin"] = "expired";
        // Settings reads through getState, never refresh: the read itself looks again at an ended token.
        const later = yield* cloud.getState;
        assert.notStrictEqual(entry(later, "barte")?.status, "valid");
        assert.strictEqual(entry(later, "barte")?.status, "expired");
        // corp is within the five minutes and has no expiry to pass: it is not probed again.
        assert.deepStrictEqual(fixture.probed, ["barte-admin", "corp-ops", "barte-admin"]);
        // The expiry passed once; the new probe was taken after it, so the next read waits its five minutes.
        yield* cloud.getState;
        assert.strictEqual(fixture.probed.length, 3);
      }),
    );
  },
);

it.effect(
  "#554/AC-1 keeps the newer probe result when an older probe of the same session finishes last",
  () => {
    const gate = Deferred.makeUnsafe<void>();
    const fixture = setup({
      probes: { "barte-admin": "ok", "corp-ops": "ok" },
      probeWith: (profile, call) =>
        profile === "barte-admin" && call === 1
          ? Deferred.await(gate).pipe(Effect.as("expired" as const))
          : undefined,
    });
    return withCloud(fixture, (cloud) =>
      Effect.gen(function* () {
        const older = yield* Effect.forkChild(control(cloud, { action: "import" }));
        yield* Effect.yieldNow;
        yield* TestClock.adjust("1 minute");
        const newer = yield* control(cloud, { action: "import" });
        assert.strictEqual(entry(newer, "barte")?.status, "valid");
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(older);
        assert.strictEqual(fixture.probed.filter((name) => name === "barte-admin").length, 2);
        const stored = yield* cloud.getState;
        assert.strictEqual(entry(stored, "barte")?.status, "valid");
      }),
    );
  },
);

it.effect("#518/AC-3 signs in through the CLI, shows the code, and ends signed in", () => {
  const gate = Deferred.makeUnsafe<void>();
  const fixture = setup({
    probes: { "barte-admin": "expired" },
    cache: { barte: '{"expiresAt":"2020-01-01T00:00:00Z"}' },
    login: (_name, onDeviceCode) =>
      Effect.gen(function* () {
        yield* onDeviceCode({ userCode: "ABCD-EFGH", verificationUri: SIGNIN_URI });
        yield* Deferred.await(gate);
        fixture.probes["barte-admin"] = "ok";
        return "succeeded" as const;
      }),
  });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      yield* cloud.getState;
      const codeShown = waitFor(cloud, (s) => s.flow?.step === "device-code");
      const done = waitFor(cloud, (s) => s.flow === null && entry(s, "barte")?.status === "valid");
      yield* control(cloud, { action: "sign-in", sessionId: "barte" });
      const shown = yield* codeShown;
      assert.strictEqual(shown.flow?.deviceCode?.userCode, "ABCD-EFGH");
      assert.strictEqual(shown.flow?.deviceCode?.verificationUri, SIGNIN_URI);
      assert.deepStrictEqual(fixture.opened, [SIGNIN_URI]);
      yield* Deferred.succeed(gate, undefined);
      const after = yield* done;
      assert.deepStrictEqual(fixture.logins, [{ name: "barte", deviceCode: true }]);
      assert.strictEqual(entry(after, "barte")?.problem, null);
    }),
  );
});

it.effect("#518/AC-3 reports a failed, timed-out or cancelled login on the row", () => {
  const outcomes: Array<[AwsLoginOutcome, string, Options]> = [
    ["failed", "failed", {}],
    ["timed-out", "expired", {}],
    [
      "failed",
      "failed",
      {
        probes: { "barte-admin": "expired" },
        cache: { barte: '{"expiresAt":"2020-01-01T00:00:00Z"}' },
      },
    ],
  ];
  return Effect.forEach(outcomes, ([outcome, problem, from]) => {
    const fixture = setup({ ...from, login: () => Effect.succeed(outcome) });
    return withCloud(fixture, (cloud) =>
      Effect.gen(function* () {
        const before = entry(yield* cloud.getState, "barte")?.status;
        const settled = waitFor(
          cloud,
          (s) => s.flow === null && entry(s, "barte")?.problem === problem,
        );
        yield* control(cloud, { action: "sign-in", sessionId: "barte" });
        const after = entry(yield* settled, "barte");
        assert.strictEqual(after?.problem, problem);
        assert.strictEqual(after?.status, before);
      }),
    );
  }).pipe(
    Effect.andThen(
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const fixture = setup({
          login: () => Deferred.await(gate).pipe(Effect.as("succeeded" as const)),
        });
        yield* withCloud(fixture, (cloud) =>
          Effect.gen(function* () {
            yield* cloud.getState;
            yield* control(cloud, { action: "sign-in", sessionId: "barte" });
            const busy = yield* control(cloud, { action: "sign-in", sessionId: "corp" });
            assert.strictEqual(busy.problem, "busy");
            const settled = waitFor(
              cloud,
              (s) => s.flow === null && entry(s, "barte")?.problem === "cancelled",
            );
            yield* control(cloud, { action: "cancel", sessionId: "barte" });
            assert.strictEqual(entry(yield* settled, "barte")?.problem, "cancelled");
          }),
        );
      }),
    ),
  );
});

it.effect("stops a sign-in that dies without writing what the defect said", () => {
  const fixture = setup({
    login: () => Effect.die(new TypeError(`bad value ${ACCESS_TOKEN}`)),
  });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      yield* cloud.getState;
      const settled = waitFor(
        cloud,
        (s) => s.flow === null && entry(s, "barte")?.problem === "failed",
      );
      yield* control(cloud, { action: "sign-in", sessionId: "barte" });
      yield* settled;
      const stopped = fixture.logs.filter((line) => line.includes("stopped unexpectedly"));
      assert.strictEqual(stopped.length, 1);
      assert.include(stopped[0], "TypeError");
      assert.include(stopped[0], "barte");
      for (const line of fixture.logs) assert.notInclude(line, ACCESS_TOKEN);
    }),
  );
});

it.effect(
  "deletes the legacy aws-sso.bin on start, and logs only the error tag when it cannot",
  () => {
    const clean = setup();
    const blocked = setup({ removeFails: "PermissionDenied" });
    const run = (fixture: ReturnType<typeof setup>) =>
      withCloud(fixture, (cloud) => cloud.getState.pipe(Effect.asVoid));
    return Effect.gen(function* () {
      yield* run(clean);
      assert.deepStrictEqual(clean.removed, [`${STATE_DIR}/aws-sso.bin|force=true`]);
      assert.deepStrictEqual(
        clean.logs.filter((line) => line.includes("legacy")),
        [],
      );
      yield* run(blocked);
      const warned = blocked.logs.filter((line) => line.includes("legacy"));
      assert.strictEqual(warned.length, 1);
      assert.include(warned[0], "PermissionDenied");
      for (const line of blocked.logs) assert.notInclude(line, ACCESS_TOKEN);
    });
  },
);

it.effect("#518/AC-4 is the not-available state when the CLI is missing or v1", () => {
  const cases: Array<[AwsCliInfo, string]> = [
    [{ state: "missing", deviceCode: false }, "cli-missing"],
    [{ state: "unsupported", deviceCode: false }, "cli-unsupported"],
  ];
  return Effect.forEach(cases, ([cli, problem]) => {
    const fixture = setup({ cli });
    return withCloud(fixture, (cloud) =>
      Effect.gen(function* () {
        const state = yield* cloud.getState;
        assert.strictEqual(state.status, "disabled");
        assert.strictEqual(state.problem, problem);
        assert.deepStrictEqual(state.sessions, []);
        assert.deepStrictEqual(fixture.probed, []);
      }),
    );
  });
});

it.effect("reads nothing while the Labs switch is off", () => {
  const fixture = setup({ enabled: false });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      const state = yield* cloud.getState;
      assert.strictEqual(state.status, "disabled");
      assert.strictEqual(state.problem, null);
      assert.deepStrictEqual(fixture.reads, []);
      assert.deepStrictEqual(fixture.probed, []);
    }),
  );
});

it.effect(
  "#518/AC-5 hands the SSM code the session's own profile and that profile's region",
  () => {
    const fixture = setup();
    return withCloud(fixture, (cloud) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* cloud.profileOf("barte"), {
          name: "barte-admin",
          region: "us-east-1",
        });
        assert.deepStrictEqual(yield* cloud.profileOf("corp"), { name: "corp-ops", region: null });
        assert.strictEqual(yield* cloud.profileOf("missing"), null);
      }),
    );
  },
);

it.effect("#518/AC-6 carries no token in the state it publishes or the logs it writes", () => {
  const fixture = setup({
    probes: { "barte-admin": "ok" },
    cache: {
      barte: `{"accessToken":"${ACCESS_TOKEN}","refreshToken":"r","expiresAt":"2026-12-20T10:00:00Z"}`,
    },
  });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      const state = yield* cloud.getState;
      assert.notInclude(JSON.stringify(state), ACCESS_TOKEN);
      for (const line of fixture.logs) assert.notInclude(line, ACCESS_TOKEN);
    }),
  );
});

it.effect("#771/AC-4 probes the profile a machine names, not the session's first one", () => {
  const fixture = setup({
    probes: { "barte-admin": "expired", "barte-dev": "ok", "corp-ops": "ok" },
  });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      yield* cloud.getState;
      yield* cloud.preferProbeProfiles(["barte-dev"]);
      const barte = entry(yield* cloud.getState, "barte");
      assert.strictEqual(barte?.status, "valid");
      assert.deepStrictEqual(barte?.activeProfile, {
        accountId: "222222222222",
        roleName: "ReadOnly",
      });
      assert.deepStrictEqual(fixture.probed, ["barte-admin", "corp-ops", "barte-dev"]);
      yield* cloud.preferProbeProfiles(["barte-dev"]);
      assert.strictEqual(fixture.probed.length, 3);
    }),
  );
});

it.effect(
  "#771/AC-5 a passed expiry with a failed check is expired, and says it was not checked",
  () => {
    const fixture = setup({
      probes: { "barte-admin": "unknown", "corp-ops": "unknown" },
      cache: {
        barte: '{"expiresAt":"1969-12-31T23:00:00Z"}',
        corp: '{"expiresAt":"1970-01-01T08:00:00Z"}',
      },
    });
    return withCloud(fixture, (cloud) =>
      Effect.gen(function* () {
        const state = yield* cloud.getState;
        assert.strictEqual(entry(state, "barte")?.status, "expired");
        assert.strictEqual(entry(state, "barte")?.expiresAt, "1969-12-31T23:00:00.000Z");
        assert.strictEqual(entry(state, "barte")?.problem, "unreachable");
        assert.strictEqual(entry(state, "corp")?.status, "signed-out");
        assert.strictEqual(entry(state, "corp")?.expiresAt, "1970-01-01T08:00:00.000Z");
      }),
    );
  },
);

it.effect("#771/AC-5 never shows a passed time beside a valid session", () => {
  const fixture = setup({
    probes: { "barte-admin": "ok", "corp-ops": "ok" },
    cache: { barte: '{"expiresAt":"1969-12-31T23:00:00Z"}' },
  });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      const barte = entry(yield* cloud.getState, "barte");
      assert.strictEqual(barte?.status, "valid");
      assert.isNull(barte?.expiresAt);
    }),
  );
});

it.effect(
  "#1017/AC-3 keeps the expiry of a refreshable session whose cached access token has ended",
  () => {
    const fixture = setup({
      probes: { "barte-admin": "ok", "corp-ops": "ok" },
      cache: {
        barte: JSON.stringify({
          accessToken: ACCESS_TOKEN,
          refreshToken: "refresh-token-value",
          clientId: "client-id-value",
          clientSecret: "client-secret-value",
          registrationExpiresAt: "1970-04-01T00:00:00Z",
          expiresAt: "1969-12-31T23:00:00Z",
        }),
      },
    });
    return withCloud(fixture, (cloud) =>
      Effect.gen(function* () {
        const barte = entry(yield* cloud.getState, "barte");
        assert.strictEqual(barte?.status, "valid");
        assert.strictEqual(barte?.expiresAt, "1969-12-31T23:00:00.000Z");
        assert.strictEqual(barte?.refreshable, true);
        assert.notMatch(JSON.stringify(barte), /token-value|client-id-value|client-secret-value/);
      }),
    );
  },
);

it.effect("#771/AC-5 reads the expiry after the probe, which may have renewed the token", () => {
  const fixture = setup({
    cache: { barte: '{"expiresAt":"1970-01-01T00:10:00Z"}' },
    probeWith: (profile) =>
      profile === "barte-admin"
        ? Effect.sync(() => {
            fixture.cache.barte = '{"expiresAt":"1970-01-01T01:10:00Z"}';
            return "ok" as const;
          })
        : undefined,
  });
  return withCloud(fixture, (cloud) =>
    Effect.gen(function* () {
      const barte = entry(yield* cloud.getState, "barte");
      assert.strictEqual(barte?.expiresAt, "1970-01-01T01:10:00.000Z");
    }),
  );
});
