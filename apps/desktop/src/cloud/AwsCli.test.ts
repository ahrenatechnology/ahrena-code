import { assert, describe, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as PlatformError from "effect/PlatformError";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";

import {
  AwsCli,
  DEVICE_CODE_LIFETIME,
  acceptVerificationUri,
  classifyProbe,
  extractDeviceCode,
  loginArgv,
  makeLayer,
  makeAwsCli,
  parseAwsVersion,
  resolveAwsExecutable,
  sessionStateOf,
  type CliInput,
  type CliResult,
} from "./AwsCli.ts";

const result = (partial: Partial<CliResult>): CliResult => ({
  exitCode: 0,
  stdout: "",
  stderr: "",
  timedOut: false,
  ...partial,
});

const SIGNIN_URI =
  "https://us-east-2.signin.aws/platform/authorize?request_uri=TEST&identitystore_id=d-0000000000";

describe("AwsCli", () => {
  it("reads the major and minor version v2 prints on stdout and v1 prints on stderr", () => {
    assert.deepStrictEqual(parseAwsVersion("aws-cli/2.22.7 Python/3.12.6 Linux/6.8 exe/x86_64"), {
      major: 2,
      minor: 22,
    });
    assert.deepStrictEqual(parseAwsVersion("aws-cli/1.27.5 Python/3.8 Linux/6.8 botocore/1.29"), {
      major: 1,
      minor: 27,
    });
    assert.strictEqual(parseAwsVersion("command not found"), null);
  });

  it("#518/AC-5 accepts the sign-in link AWS answers with on the region's signin.aws host", () => {
    assert.strictEqual(acceptVerificationUri(SIGNIN_URI), SIGNIN_URI);
    assert.strictEqual(
      acceptVerificationUri("https://device.sso.us-east-2.amazonaws.com/?user_code=ABCD-EFGH"),
      "https://device.sso.us-east-2.amazonaws.com/?user_code=ABCD-EFGH",
    );
    assert.strictEqual(
      acceptVerificationUri("https://d-0000000000.awsapps.com/start/#/device"),
      "https://d-0000000000.awsapps.com/start/#/device",
    );
  });

  it("refuses a link that is not a plain https AWS address", () => {
    for (const raw of [
      "http://us-east-2.signin.aws/x",
      "https://user:pw@us-east-2.signin.aws/x",
      "https://us-east-2.signin.aws:8443/x",
      "https://evilsignin.aws.example.com/x",
      "https://notamazonaws.com/x",
      "https://us-east-2.signin.aws./x",
      "https://x.s3.amazonaws.com/",
      "https://abc.execute-api.us-east-1.amazonaws.com/",
      "https://my-elb-1.us-east-1.elb.amazonaws.com/",
      "https://device.sso.evil.amazonaws.com/",
      "https://device.sso.us-east-2.amazonaws.com.evil.example/",
      "https://x.signin.aws/",
      "https://evil.us-east-2.signin.aws/",
      "https://x.awsapps.cn/",
      "https://device.sso.cn-north-1.amazonaws.com.cn.evil.example/",
      "https://x.s3.cn-north-1.amazonaws.com.cn/",
      "https://awsapps.com/x",
      "javascript:alert(1)",
      `https://us-east-2.signin.aws/${"a".repeat(2100)}`,
    ]) {
      assert.strictEqual(acceptVerificationUri(raw), null, raw);
    }
  });

  it("accepts the China partition's device host only with a real region", () => {
    const uri = "https://device.sso.cn-north-1.amazonaws.com.cn/?user_code=ABCD-EFGH";
    assert.strictEqual(acceptVerificationUri(uri), uri);
    assert.strictEqual(acceptVerificationUri("https://device.sso.evil.amazonaws.com.cn/"), null);
  });

  it.effect("resolves aws only from the absolute entries of PATH, the first hit winning", () =>
    Effect.gen(function* () {
      const hits = new Set(["/opt/aws/aws", "/usr/bin/aws", "bin/aws", "aws"]);
      const lookup = (path: string | undefined) => ({
        platform: "linux" as const,
        path,
        pathExt: undefined,
        isFile: (candidate: string) => Effect.succeed(hits.has(candidate)),
      });
      assert.strictEqual(
        yield* resolveAwsExecutable(lookup(":bin::/opt/aws:/usr/bin")),
        "/opt/aws/aws",
      );
      assert.strictEqual(yield* resolveAwsExecutable(lookup(":bin:.:./x:")), null);
      assert.strictEqual(yield* resolveAwsExecutable(lookup("/nowhere:/usr/local")), null);
      assert.strictEqual(yield* resolveAwsExecutable(lookup(undefined)), null);
      assert.strictEqual(yield* resolveAwsExecutable(lookup("")), null);
    }),
  );

  it.effect("resolves aws on Windows through PATHEXT, on ; entries, never from the cwd", () =>
    Effect.gen(function* () {
      const hits = new Set([
        "C:\\cli\\aws.cmd",
        "C:\\cli\\aws.exe",
        "C:\\late\\aws.exe",
        "tools\\aws.exe",
        "aws.exe",
      ]);
      const lookup = (path: string | undefined, pathExt: string | undefined) => ({
        platform: "win32" as const,
        path,
        pathExt,
        isFile: (candidate: string) => Effect.succeed(hits.has(candidate)),
      });
      assert.strictEqual(
        yield* resolveAwsExecutable(lookup("tools;;C:\\cli;C:\\late", ".COM;.EXE;.CMD")),
        "C:\\cli\\aws.exe",
      );
      assert.strictEqual(
        yield* resolveAwsExecutable(lookup('"C:\\cli"', ".CMD;.EXE")),
        "C:\\cli\\aws.cmd",
      );
      assert.strictEqual(
        yield* resolveAwsExecutable(lookup("C:\\late", undefined)),
        "C:\\late\\aws.exe",
      );
      assert.strictEqual(yield* resolveAwsExecutable(lookup("tools;.;\\rooted", ".EXE")), null);
    }),
  );

  it("#518/AC-3 takes the link and the code from what the login prints", () => {
    const printed = [
      "Browser will not be automatically opened.",
      "Please visit the following URL:",
      "",
      SIGNIN_URI,
      "",
      "Then enter the code:",
      "",
      "ABCD-EFGH",
    ].join("\n");
    assert.deepStrictEqual(extractDeviceCode(printed), {
      userCode: "ABCD-EFGH",
      verificationUri: SIGNIN_URI,
    });
    assert.strictEqual(extractDeviceCode(`${SIGNIN_URI}\n`), null);
    assert.strictEqual(extractDeviceCode("Then enter the code:\n\nABCD-EFGH"), null);
  });

  it("#518/AC-3 builds the login command from a name checked against the safe pattern", () => {
    assert.deepStrictEqual(loginArgv({ kind: "sso-session", name: "barte" }, false), [
      "sso",
      "login",
      "--sso-session",
      "barte",
    ]);
    assert.deepStrictEqual(loginArgv({ kind: "legacy", name: "old.profile" }, true), [
      "sso",
      "login",
      "--profile",
      "old.profile",
      "--use-device-code",
      "--no-browser",
    ]);
    assert.strictEqual(loginArgv({ kind: "sso-session", name: "-oops" }, false), null);
    assert.strictEqual(loginArgv({ kind: "sso-session", name: "a b; rm" }, false), null);
  });

  it("#518/AC-2 tells signed in from expired from unknown by the exit and stderr only", () => {
    assert.deepStrictEqual(
      classifyProbe(result({ stdout: '{"UserId":"X","Account":"123456789012","Arn":"arn:x"}' })),
      { result: "ok", accountId: "123456789012" },
    );
    assert.deepStrictEqual(classifyProbe(result({ stdout: "not json" })), {
      result: "ok",
      accountId: null,
    });
    assert.strictEqual(
      classifyProbe(
        result({
          exitCode: 255,
          stderr: "Error when retrieving token from sso: Token has expired and refresh failed",
        }),
      ).result,
      "expired",
    );
    assert.strictEqual(
      classifyProbe(
        result({ exitCode: 255, stderr: "Error loading SSO Token: Token for x does not exist" }),
      ).result,
      "expired",
    );
    assert.strictEqual(
      classifyProbe(
        result({ exitCode: 255, stdout: "Token has expired", stderr: "Could not connect" }),
      ).result,
      "unknown",
    );
    assert.strictEqual(classifyProbe(result({ exitCode: null, timedOut: true })).result, "unknown");
    assert.strictEqual(classifyProbe(result({ exitCode: null })).result, "unknown");
  });

  it("#518/AC-2 maps a probe and the cache file to the row's state", () => {
    assert.strictEqual(sessionStateOf("ok", false), "valid");
    assert.strictEqual(sessionStateOf("expired", true), "expired");
    assert.strictEqual(sessionStateOf("expired", false), "never");
    assert.strictEqual(sessionStateOf("unknown", true), "unknown");
    assert.strictEqual(sessionStateOf("unknown", false), "unknown");
    assert.strictEqual(sessionStateOf(null, true), "unknown");
    assert.strictEqual(sessionStateOf(null, false), "never");
  });

  const cliOver = (script: (input: CliInput) => CliResult) =>
    makeAwsCli({ run: (input) => Effect.sync(() => script(input)) });

  it.effect("#518/AC-4 finds the CLI, and refuses a missing one and v1", () =>
    Effect.gen(function* () {
      const v2 = yield* cliOver(() => result({ stdout: "aws-cli/2.22.7 Python/3.12" })).detect;
      assert.deepStrictEqual(v2, { state: "ready", deviceCode: true });
      const older = yield* cliOver(() => result({ stdout: "aws-cli/2.9.1 Python/3.9" })).detect;
      assert.deepStrictEqual(older, { state: "ready", deviceCode: false });
      const v1 = yield* cliOver(() => result({ stderr: "aws-cli/1.27.5 Python/3.8" })).detect;
      assert.strictEqual(v1.state, "unsupported");
      const missing = yield* cliOver(() => result({ exitCode: null })).detect;
      assert.strictEqual(missing.state, "missing");
    }),
  );

  it.effect("#518/AC-2 probes with the profile as one argument and never with a bad name", () =>
    Effect.gen(function* () {
      const seen: Array<ReadonlyArray<string>> = [];
      const cli = cliOver((input) => {
        seen.push(input.args);
        return result({ stdout: '{"Account":"123456789012"}' });
      });
      assert.strictEqual((yield* cli.probe("barte-admin")).result, "ok");
      assert.strictEqual((yield* cli.probe("--endpoint-url=x")).result, "unknown");
      assert.deepStrictEqual(seen, [
        ["sts", "get-caller-identity", "--profile", "barte-admin", "--output", "json"],
      ]);
    }),
  );

  it.effect("#518/AC-3 publishes the code once and reports how the login ended", () =>
    Effect.gen(function* () {
      const published: Array<string> = [];
      const cli = makeAwsCli({
        run: (input) =>
          Effect.gen(function* () {
            yield* input.onStdout?.("Please visit the following URL:\n\n") ?? Effect.void;
            yield* (
              input.onStdout?.(`${SIGNIN_URI}\n\nThen enter the code:\n\nABCD-EFGH\n`) ??
              Effect.void
            );
            yield* input.onStdout?.("ABCD-EFGH\n") ?? Effect.void;
            return result({ exitCode: 0 });
          }),
      });
      const outcome = yield* cli.login({
        target: { kind: "sso-session", name: "barte" },
        deviceCode: true,
        onDeviceCode: (code) => Effect.sync(() => void published.push(code.userCode)),
      });
      assert.strictEqual(outcome, "succeeded");
      assert.deepStrictEqual(published, ["ABCD-EFGH"]);

      const failed = yield* cliOver(() => result({ exitCode: 255 })).login({
        target: { kind: "sso-session", name: "barte" },
        deviceCode: false,
        onDeviceCode: () => Effect.void,
      });
      assert.strictEqual(failed, "failed");
      const timedOut = yield* cliOver(() => result({ exitCode: null, timedOut: true })).login({
        target: { kind: "sso-session", name: "barte" },
        deviceCode: false,
        onDeviceCode: () => Effect.void,
      });
      assert.strictEqual(timedOut, "timed-out");
      const unsafe = yield* cliOver(() => result({})).login({
        target: { kind: "sso-session", name: "-x" },
        deviceCode: false,
        onDeviceCode: () => Effect.void,
      });
      assert.strictEqual(unsafe, "failed");

      const timeouts: Array<Duration.Input> = [];
      yield* cliOver((input) => (timeouts.push(input.timeout), result({}))).login({
        target: { kind: "sso-session", name: "barte" },
        deviceCode: true,
        onDeviceCode: () => Effect.void,
      });
      assert.isAtLeast(
        Duration.toMillis(timeouts[0] ?? 0),
        Duration.toMillis(DEVICE_CODE_LIFETIME),
      );
    }),
  );

  it.effect("#518/AC-3 reports a login that ends after the code's lifetime as timed out", () =>
    Effect.gen(function* () {
      const target = { kind: "sso-session", name: "barte" } as const;
      const login = (run: (input: CliInput) => Effect.Effect<CliResult>) =>
        makeAwsCli({ run }).login({ target, deviceCode: true, onDeviceCode: () => Effect.void });
      const printCode = (input: CliInput) =>
        input.onStdout?.(`${SIGNIN_URI}\n\nThen enter the code:\n\nABCD-EFGH\n`) ?? Effect.void;

      const lapsed = yield* login((input) =>
        Effect.gen(function* () {
          yield* printCode(input);
          yield* TestClock.adjust(Duration.sum(DEVICE_CODE_LIFETIME, Duration.seconds(1)));
          return result({ exitCode: 255 });
        }),
      );
      assert.strictEqual(lapsed, "timed-out");

      const early = yield* login((input) =>
        Effect.gen(function* () {
          yield* printCode(input);
          yield* TestClock.adjust(Duration.minutes(2));
          return result({ exitCode: 255 });
        }),
      );
      assert.strictEqual(early, "failed");

      const neverShown = yield* login(() =>
        Effect.gen(function* () {
          yield* TestClock.adjust(Duration.sum(DEVICE_CODE_LIFETIME, Duration.seconds(1)));
          return result({ exitCode: 255 });
        }),
      );
      assert.strictEqual(neverShown, "failed");

      const reported = yield* login(() =>
        Effect.succeed(result({ exitCode: 255, stderr: "The device code has expired." })),
      );
      assert.strictEqual(reported, "timed-out");

      const denied = yield* login(() =>
        Effect.succeed(result({ exitCode: 255, stderr: "access denied by the user" })),
      );
      assert.strictEqual(denied, "failed");
    }),
  );

  it.effect(
    "logs the operation and the failure's tag when the process cannot run, and no output",
    () =>
      Effect.gen(function* () {
        const logs: string[] = [];
        const spawner = ChildProcessSpawner.make(() =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "ChildProcess",
              method: "spawn",
              description: "aws --profile secret-profile: SECRET-OUTPUT",
            }),
          ),
        );
        const shell = Layer.succeed(DesktopShellEnvironment.DesktopShellEnvironment, {
          awaitDiscovery: Effect.succeed(true),
        } as unknown as DesktopShellEnvironment.DesktopShellEnvironment["Service"]); // The process layer waits on discovery and uses nothing else.
        const logger = Logger.layer([
          Logger.make((entry) => {
            logs.push(JSON.stringify(entry.message));
          }),
        ]);
        const probe = yield* AwsCli.pipe(
          Effect.flatMap((cli) => cli.probe("secret-profile")),
          Effect.provide(
            makeLayer(Effect.succeed("/usr/bin/aws")).pipe(
              Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
              Layer.provide(shell),
              Layer.provideMerge(logger),
            ),
          ),
        );
        assert.deepStrictEqual(probe, { result: "unknown", accountId: null });
        assert.strictEqual(logs.length, 1);
        assert.include(logs[0], "sts");
        assert.include(logs[0], "NotFound");
        assert.notInclude(logs[0], "secret-profile");
        assert.notInclude(logs[0], "SECRET-OUTPUT");
      }),
  );

  it.effect("does not spawn when no absolute PATH entry has aws, and reports the CLI missing", () =>
    Effect.gen(function* () {
      let spawned = 0;
      const spawner = ChildProcessSpawner.make(() => {
        spawned += 1;
        return Effect.die("spawned");
      });
      const shell = Layer.succeed(DesktopShellEnvironment.DesktopShellEnvironment, {
        awaitDiscovery: Effect.succeed(true),
      } as unknown as DesktopShellEnvironment.DesktopShellEnvironment["Service"]); // The process layer waits on discovery and uses nothing else.
      const info = yield* AwsCli.pipe(
        Effect.flatMap((cli) => cli.detect),
        Effect.provide(
          makeLayer(Effect.succeed(null)).pipe(
            Layer.provide(Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner)),
            Layer.provide(shell),
          ),
        ),
      );
      assert.deepStrictEqual(info, { state: "missing", deviceCode: false });
      assert.strictEqual(spawned, 0);
    }),
  );
});
