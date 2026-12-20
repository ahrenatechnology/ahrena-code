import { assert, describe, it } from "@effect/vitest";
import type { DesktopAwsState } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import { TestClock } from "effect/testing";

import {
  AwsCredentialsUnavailableError,
  DesktopAwsCredentials,
} from "../../cloud/DesktopAwsCredentials.ts";
import { DesktopAwsCloud } from "../../cloud/DesktopAwsCloud.ts";
import {
  makeSsmMachineLister,
  searchMachines,
  SsmMachineListError,
  SsmMachineLister,
  type SsmSdkDescribe,
  type SsmSdkDescribeInput,
  type SsmSdkDescribeOutput,
} from "./SsmMachineSearch.ts";

const SECRET = "secret-access-key-of-the-role-9f8e7d";
const environment = {
  AWS_ACCESS_KEY_ID: Redacted.make("AKIAEXAMPLE"),
  AWS_SECRET_ACCESS_KEY: Redacted.make(SECRET),
  AWS_SESSION_TOKEN: Redacted.make("role-session-token"),
  AWS_REGION: "sa-east-1",
};
const input = { region: "sa-east-1", environment };
const idOf = (n: number) => `i-${n.toString(16).padStart(17, "0")}`;
const online = (n: number, extra: Record<string, string> = {}) => ({
  InstanceId: idOf(n),
  PingStatus: "Online",
  ...extra,
});
const named = (name: string) => Object.assign(new Error(`boom ${SECRET}`), { name });

const listWith = (send: SsmSdkDescribe, limits?: Parameters<typeof makeSsmMachineLister>[1]) =>
  makeSsmMachineLister(send, limits).list(input);
const answering =
  (...pages: ReadonlyArray<SsmSdkDescribeOutput>): SsmSdkDescribe =>
  async (call) =>
    pages[call.nextToken === undefined ? 0 : Number(call.nextToken.slice(1))] ?? {};
const never: SsmSdkDescribe = () => new Promise<SsmSdkDescribeOutput>(() => {});

describe("#445/AC-5 the managed machines of a session and region", () => {
  it.effect(
    "asks for the online machines of the region with the role credentials, 50 at a time",
    () => {
      const seen: SsmSdkDescribeInput[] = [];
      return Effect.gen(function* () {
        yield* listWith(async (call) => {
          seen.push(call);
          return {};
        });
        assert.equal(seen.length, 1);
        assert.equal(seen[0]?.region, "sa-east-1");
        assert.equal(seen[0]?.maxResults, 50);
        assert.isUndefined(seen[0]?.nextToken);
        assert.equal(seen[0]?.credentials.secretAccessKey, SECRET);
        assert.isFalse(seen[0]?.abortSignal.aborted);
      });
    },
  );

  it.effect("keeps only the machines that answer Online, whatever AWS returned", () =>
    Effect.gen(function* () {
      const result = yield* listWith(
        answering({
          InstanceInformationList: [
            online(1),
            { InstanceId: idOf(2), PingStatus: "ConnectionLost" },
            { InstanceId: idOf(3), PingStatus: "Inactive" },
            { InstanceId: idOf(4) },
            online(5),
          ],
        }),
      );
      assert.deepEqual(
        result.machines.map((machine) => machine.id),
        [idOf(1), idOf(5)],
      );
    }),
  );

  it.effect("names a machine by Name, else ComputerName, with its platform, or null", () =>
    Effect.gen(function* () {
      const result = yield* listWith(
        answering({
          InstanceInformationList: [
            online(1, { Name: "api", ComputerName: "ip-10-0-0-1", PlatformType: "Linux" }),
            online(2, { ComputerName: "ip-10-0-0-2", PlatformType: "Windows" }),
            online(3),
          ],
        }),
      );
      assert.deepEqual(result.machines, [
        { id: idOf(1), name: "api", platform: "Linux" },
        { id: idOf(2), name: "ip-10-0-0-2", platform: "Windows" },
        { id: idOf(3), name: null, platform: null },
      ]);
    }),
  );

  it.effect("sorts by name, without a name last, then by id", () =>
    Effect.gen(function* () {
      const result = yield* listWith(
        answering({
          InstanceInformationList: [
            online(4),
            online(3, { Name: "worker" }),
            online(2, { Name: "Api" }),
            online(1),
          ],
        }),
      );
      assert.deepEqual(
        result.machines.map((machine) => machine.id),
        [idOf(2), idOf(3), idOf(1), idOf(4)],
      );
    }),
  );

  it.effect(
    "drops an entry whose id is not a managed node id, and a repeated one, and lists the rest",
    () =>
      Effect.gen(function* () {
        const result = yield* listWith(
          answering({
            InstanceInformationList: [
              online(1),
              { InstanceId: "../../etc", PingStatus: "Online" },
              { InstanceId: "i-XYZ", PingStatus: "Online" },
              { PingStatus: "Online" },
              online(1),
              { InstanceId: "mi-0123456789abcdef0", PingStatus: "Online" },
            ],
          }),
        );
        assert.deepEqual(
          result.machines.map((machine) => machine.id),
          [idOf(1), "mi-0123456789abcdef0"],
        );
      }),
  );

  it.effect("cleans the name and the platform and bounds their length before they leave", () =>
    Effect.gen(function* () {
      const result = yield* listWith(
        answering({
          InstanceInformationList: [
            online(1, { Name: "  api\u0007\n\u202eserver\u200b  ", PlatformType: "Lin\u0000ux" }),
            online(2, { Name: "x".repeat(200), PlatformType: "p".repeat(100) }),
            online(3, { Name: " \t\u0007 ", ComputerName: "" }),
          ],
        }),
      );
      assert.equal(result.machines[0]?.name, "api server");
      assert.equal(result.machines[0]?.platform, "Lin ux");
      assert.equal(result.machines[1]?.name?.length, 64);
      assert.equal(result.machines[1]?.platform?.length, 32);
      assert.isNull(result.machines[2]?.name);
    }),
  );

  it.effect("follows the next token until AWS gives none, and says the list is whole", () => {
    const tokens: Array<string | undefined> = [];
    return Effect.gen(function* () {
      const pages = answering(
        { InstanceInformationList: [online(1)], NextToken: "t1" },
        { InstanceInformationList: [online(2)], NextToken: "t2" },
        { InstanceInformationList: [online(3)] },
      );
      const result = yield* listWith(async (call) => {
        tokens.push(call.nextToken);
        return pages(call);
      });
      assert.deepEqual(tokens, [undefined, "t1", "t2"]);
      assert.equal(result.machines.length, 3);
      assert.isFalse(result.truncated);
    });
  });

  it.effect("stops at an empty next token, whole", () => {
    let calls = 0;
    return Effect.gen(function* () {
      const result = yield* listWith(async () => {
        calls += 1;
        return { InstanceInformationList: [online(1)], NextToken: "" };
      });
      assert.equal(calls, 1);
      assert.isFalse(result.truncated);
    });
  });

  it.effect("stops at a next token it has already followed, and says the list was cut", () => {
    let calls = 0;
    return Effect.gen(function* () {
      const result = yield* listWith(async () => {
        calls += 1;
        return { InstanceInformationList: [online(calls)], NextToken: "t1" };
      });
      assert.equal(calls, 2);
      assert.equal(result.machines.length, 2);
      assert.isTrue(result.truncated);
    });
  });

  it.effect("stops at the page bound with the list cut, whatever AWS still holds", () => {
    let calls = 0;
    return Effect.gen(function* () {
      const result = yield* listWith(
        async () => {
          calls += 1;
          return { InstanceInformationList: [online(calls)], NextToken: `t${calls}` };
        },
        { pages: 3 },
      );
      assert.equal(calls, 3);
      assert.equal(result.machines.length, 3);
      assert.isTrue(result.truncated);
    });
  });

  it.effect("does not say the list was cut when the last page at the bound has no next token", () =>
    Effect.gen(function* () {
      const result = yield* listWith(
        answering(
          { InstanceInformationList: [online(1)], NextToken: "t1" },
          {
            InstanceInformationList: [online(2)],
          },
        ),
        { pages: 2 },
      );
      assert.equal(result.machines.length, 2);
      assert.isFalse(result.truncated);
    }),
  );

  it.effect("gives what it has, cut, when the overall time runs out on a later page", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        listWith(
          async (call) =>
            call.nextToken === undefined
              ? { InstanceInformationList: [online(1)], NextToken: "t1" }
              : never(call),
          { requestTimeout: "60 seconds", totalTimeout: "30 seconds" },
        ),
      );
      yield* TestClock.adjust("30 seconds");
      const result = yield* Fiber.join(fiber);
      assert.equal(result.machines.length, 1);
      assert.isTrue(result.truncated);
    }),
  );

  it.effect(
    "is timed-out, not an empty list, when the overall time runs out with nothing found",
    () =>
      Effect.gen(function* () {
        const fiber = yield* Effect.forkChild(
          listWith(never, { requestTimeout: "60 seconds", totalTimeout: "30 seconds" }).pipe(
            Effect.flip,
          ),
        );
        yield* TestClock.adjust("30 seconds");
        const error = yield* Fiber.join(fiber);
        assert.instanceOf(error, SsmMachineListError);
        assert.equal(error.reason, "timed-out");
      }),
  );

  it.effect("is timed-out when one request outlasts its limit, and aborts it", () => {
    const seen: SsmSdkDescribeInput[] = [];
    return Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        listWith((call) => {
          seen.push(call);
          return never(call);
        }).pipe(Effect.flip),
      );
      yield* TestClock.adjust("15 seconds");
      const error = yield* Fiber.join(fiber);
      assert.equal(error.reason, "timed-out");
      assert.isTrue(seen[0]?.abortSignal.aborted);
    });
  });

  it.effect.each([
    ["ExpiredTokenException", "expired"],
    ["RequestExpired", "expired"],
    ["AccessDeniedException", "denied"],
    ["UnrecognizedClientException", "denied"],
    ["TargetNotConnected", "failed"],
    ["InternalFailure", "failed"],
  ] as const)("the SDK exception %s is the reason %s", ([name, reason]) =>
    Effect.gen(function* () {
      const error = yield* listWith(async () => {
        throw named(name);
      }).pipe(Effect.flip);
      assert.equal(error.reason, reason);
      assert.equal(error.exceptionName, name);
    }),
  );

  it.effect("keeps the exception's name, request id and status, and never its message", () =>
    Effect.gen(function* () {
      const error = yield* listWith(async () => {
        throw Object.assign(named("AccessDeniedException"), {
          $metadata: { requestId: "req-1", httpStatusCode: 400, extendedRequestId: "x" },
        });
      }).pipe(Effect.flip);
      assert.deepEqual(
        { name: error.exceptionName, id: error.requestId, status: error.httpStatusCode },
        { name: "AccessDeniedException", id: "req-1", status: 400 },
      );
      assert.notInclude(JSON.stringify(error), SECRET);
      assert.notInclude(error.message, SECRET);
    }),
  );

  it.effect("fails the list when a later page fails, rather than giving a part as the whole", () =>
    Effect.gen(function* () {
      const error = yield* listWith(async (call) => {
        if (call.nextToken === undefined)
          return { InstanceInformationList: [online(1)], NextToken: "t1" };
        throw named("ThrottlingException");
      }).pipe(Effect.flip);
      assert.equal(error.reason, "failed");
    }),
  );

  it.effect("is denied, with no call, when the environment holds no credentials", () => {
    let calls = 0;
    return Effect.gen(function* () {
      const error = yield* makeSsmMachineLister(async () => {
        calls += 1;
        return {};
      })
        .list({ region: "sa-east-1", environment: { AWS_REGION: "sa-east-1" } })
        .pipe(Effect.flip);
      assert.equal(error.reason, "denied");
      assert.equal(calls, 0);
    });
  });
});

const NOW = Date.parse("2026-01-01T12:00:00.000Z");
const request = { sessionId: "acme", region: "us-east-2" };

const stateWith = (
  status: DesktopAwsState["sessions"][number]["status"],
  expiresAt: string | null,
): DesktopAwsState => ({
  status: "idle",
  sessions: [
    {
      id: "acme",
      setup: { startUrl: "https://acme.awsapps.com/start", region: "sa-east-1" },
      status,
      expiresAt,
      profiles: [],
      activeProfile: { accountId: "111111111111", roleName: "Admin" },
      problem: null,
    },
  ],
  importable: [],
  flow: null,
  problem: null,
});

interface Harness {
  readonly listed: Array<{ region: string; environment: unknown }>;
  readonly profiles: Array<unknown>;
  readonly layer: Layer.Layer<DesktopAwsCloud | DesktopAwsCredentials | SsmMachineLister>;
}

const harness = (
  aws: DesktopAwsState,
  outcome: ReturnType<SsmMachineLister["Service"]["list"]> = Effect.succeed({
    machines: [{ id: idOf(1), name: "api", platform: "Linux" }],
    truncated: false,
  }),
  credentialsFail = false,
): Harness => {
  const listed: Harness["listed"] = [];
  const profiles: unknown[] = [];
  return {
    listed,
    profiles,
    layer: Layer.mergeAll(
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the cloud service is read for its state alone; a sign-in would be a call this mock does not have
      Layer.mock(DesktopAwsCloud)({ getState: Effect.succeed(aws) }),
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- only the environment of a profile is read
      Layer.mock(DesktopAwsCredentials)({
        environment: (profile) => {
          profiles.push(profile);
          return credentialsFail
            ? Effect.fail(new AwsCredentialsUnavailableError({ reason: "expired" }))
            : Effect.succeed(environment);
        },
      }),
      Layer.succeed(SsmMachineLister, {
        list: (call) => {
          listed.push(call);
          return outcome;
        },
      }),
    ),
  };
};

describe("#445/AC-5 the search the person asks for", () => {
  it.effect("lists the machines of the session in the region it was asked for", () => {
    const h = harness(stateWith("valid", "2026-01-01T18:00:00.000Z"));
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const result = yield* searchMachines(true, request);
      assert.deepEqual(result, {
        status: "ok",
        machines: [{ id: idOf(1), name: "api", platform: "Linux" }],
        truncated: false,
      });
      assert.deepEqual(h.profiles, [
        { sessionId: "acme", accountId: "111111111111", roleName: "Admin" },
      ]);
      assert.deepEqual(h.listed, [{ region: "us-east-2", environment }]);
    }).pipe(Effect.provide(h.layer));
  });

  it.effect("says the cut when the list was cut", () => {
    const h = harness(
      stateWith("valid", "2026-01-01T18:00:00.000Z"),
      Effect.succeed({ machines: [], truncated: true }),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      assert.deepEqual(yield* searchMachines(true, request), {
        status: "ok",
        machines: [],
        truncated: true,
      });
    }).pipe(Effect.provide(h.layer));
  });

  it.effect("is disabled, and calls nothing, while Labs is off", () => {
    const h = harness(stateWith("valid", "2026-01-01T18:00:00.000Z"));
    return Effect.gen(function* () {
      assert.deepEqual(yield* searchMachines(false, request), { status: "disabled" });
      assert.equal(h.listed.length, 0);
      assert.equal(h.profiles.length, 0);
    }).pipe(Effect.provide(h.layer));
  });

  it.effect.each([
    ["a session that is signed out", "signed-out", null],
    ["a session that expired", "expired", "2026-01-01T09:00:00.000Z"],
    ["a session that is signing in again", "signing-in", "2026-01-01T18:00:00.000Z"],
    ["a valid session whose expiry has passed by the clock", "valid", "2026-01-01T11:59:59.999Z"],
    ["a valid session that expires this instant", "valid", "2026-01-01T12:00:00.000Z"],
    ["a valid session that names no expiry", "valid", null],
  ] as const)("is expired for %s, with no sign-in and no call", ([, status, expiresAt]) => {
    const h = harness(stateWith(status, expiresAt));
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      assert.deepEqual(yield* searchMachines(true, request), {
        status: "error",
        reason: "expired",
      });
      assert.equal(h.listed.length, 0);
      assert.equal(h.profiles.length, 0);
    }).pipe(Effect.provide(h.layer));
  });

  it.effect("fails, with no call, for a session the desktop does not know", () => {
    const h = harness(stateWith("valid", "2026-01-01T18:00:00.000Z"));
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      assert.deepEqual(yield* searchMachines(true, { ...request, sessionId: "other" }), {
        status: "error",
        reason: "failed",
      });
      assert.equal(h.listed.length, 0);
    }).pipe(Effect.provide(h.layer));
  });

  it.effect("is expired when the credentials are gone though the session reads valid", () => {
    const h = harness(
      stateWith("valid", "2026-01-01T18:00:00.000Z"),
      Effect.succeed({ machines: [], truncated: false }),
      true,
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      assert.deepEqual(yield* searchMachines(true, request), {
        status: "error",
        reason: "expired",
      });
      assert.equal(h.listed.length, 0);
    }).pipe(Effect.provide(h.layer));
  });

  it.effect.each(["expired", "denied", "timed-out", "failed"] as const)(
    "gives the reason %s and nothing AWS said",
    (reason) => {
      const h = harness(
        stateWith("valid", "2026-01-01T18:00:00.000Z"),
        Effect.fail(
          new SsmMachineListError({
            reason,
            exceptionName: "AccessDeniedException",
            requestId: "req-9",
            httpStatusCode: 400,
          }),
        ),
      );
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const result = yield* searchMachines(true, request);
        assert.deepEqual(result, { status: "error", reason });
      }).pipe(Effect.provide(h.layer));
    },
  );

  it.effect(
    "reports the named fields of a failure, and never the credentials or the machines",
    () => {
      const lines: string[] = [];
      const logger = Logger.make(({ message }) => {
        lines.push(JSON.stringify(message));
      });
      const h = harness(
        stateWith("valid", "2026-01-01T18:00:00.000Z"),
        Effect.fail(
          new SsmMachineListError({
            reason: "denied",
            exceptionName: "AccessDeniedException",
            requestId: "req-9",
            httpStatusCode: 400,
          }),
        ),
      );
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        yield* searchMachines(true, request);
        const text = lines.join("\n");
        assert.include(text, "AccessDeniedException");
        assert.include(text, "req-9");
        assert.include(text, "DescribeInstanceInformation");
        for (const forbidden of [SECRET, "111111111111", "AKIAEXAMPLE", "acme"]) {
          assert.notInclude(text, forbidden);
        }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(h.layer, Logger.layer([logger], { mergeWithExisting: false })),
        ),
      );
    },
  );
});
