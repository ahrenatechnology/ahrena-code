import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  acceptVerificationUri,
  classifyProbe,
  extractDeviceCode,
  loginArgv,
  makeAwsCli,
  parseAwsVersion,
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
      "javascript:alert(1)",
      `https://us-east-2.signin.aws/${"a".repeat(2100)}`,
    ]) {
      assert.strictEqual(acceptVerificationUri(raw), null, raw);
    }
  });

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
    }),
  );
});
