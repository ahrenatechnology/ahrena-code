import { DesktopAwsState, type DesktopAwsAction } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";

type AwsOperation = "refresh" | "sign-in" | "verify";

class AwsCommandError extends Schema.TaggedError<AwsCommandError>()("AwsCommandError", {
  reason: Schema.Literals([
    "exit-code",
    "timeout",
    "output-limit",
    "decode-failed",
    "spawn-failed",
  ]),
  exitCode: Schema.NullOr(Schema.Number),
}) {
  override get message() {
    return "AWS CLI command could not be completed.";
  }
}
export class DesktopAwsCloud extends Context.Service<
  DesktopAwsCloud,
  {
    readonly getState: Effect.Effect<DesktopAwsState>;
    readonly refresh: Effect.Effect<DesktopAwsState>;
    readonly control: (action: DesktopAwsAction) => Effect.Effect<DesktopAwsState>;
    readonly configure: Effect.Effect<void>;
    readonly subscribe: (
      listener: (state: DesktopAwsState) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/cloud/DesktopAwsCloud") {}

const make = Effect.gen(function* () {
  const settings = yield* DesktopClientSettings.DesktopClientSettings;
  const shell = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const scope = yield* Scope.Scope;
  const changes = yield* PubSub.sliding<void>(1);
  let state: DesktopAwsState = {
    status: "unchecked",
    profiles: [],
    activeProfile: null,
    problem: null,
  };
  let active: { profile: string; cancel: Deferred.Deferred<void> } | null = null;
  let refreshing = false;
  const enabled = settings.get.pipe(
    Effect.map((value) => Option.isSome(value) && value.value.cloudConnectionsEnabled),
    Effect.orElseSucceed(() => false),
  );
  const getState = Effect.gen(function* () {
    return (yield* enabled)
      ? state
      : { status: "disabled" as const, profiles: [], activeProfile: null, problem: null };
  });
  const emit = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const warnCommandFailed = (
    operation: AwsOperation,
    error: AwsCommandError,
  ): Effect.Effect<void> =>
    Effect.logWarning("Could not run the AWS CLI command.", {
      operation,
      reason: error.reason,
      exitCode: error.exitCode,
    });
  const run = Effect.fn("DesktopAwsCloud.run")(function* (
    args: readonly string[],
    capture = true,
    login = false,
  ) {
    yield* shell.awaitDiscovery;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(platform === "win32" ? "aws.exe" : "aws", args, {
            stdin: "ignore",
            killSignal: "SIGTERM",
            forceKillAfter: "2 seconds",
            extendEnv: true,
            env: { AWS_PAGER: "", AWS_CLI_AUTO_PROMPT: "off" },
          }),
        );
        let bytes = 0;
        const output = capture
          ? child.stdout.pipe(
              Stream.mapEffect((chunk) => {
                bytes += chunk.length;
                return bytes > 65_536
                  ? Effect.fail(new AwsCommandError({ reason: "output-limit", exitCode: null }))
                  : Effect.succeed(chunk);
              }),
              Stream.decodeText(),
              Stream.mkString,
            )
          : child.stdout.pipe(Stream.runDrain, Effect.as(""));
        const [stdout, , code] = yield* Effect.all(
          [output, child.stderr.pipe(Stream.runDrain), child.exitCode],
          { concurrency: "unbounded" },
        );
        return { stdout, code: Number(code) };
      }),
    ).pipe(
      Effect.timeout(login ? "5 minutes" : "15 seconds"),
      Effect.mapError((error) =>
        error._tag === "AwsCommandError"
          ? error
          : new AwsCommandError({
              reason: error._tag === "TimeoutError" ? "timeout" : "spawn-failed",
              exitCode: null,
            }),
      ),
    );
  });
  const profiles = Effect.gen(function* () {
    const result = yield* run(["configure", "list-profiles"]);
    if (result.code !== 0)
      return yield* new AwsCommandError({ reason: "exit-code", exitCode: result.code });
    const names = [
      ...new Set(
        result.stdout
          .split(/\r?\n/)
          .filter((name) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(name)),
      ),
    ];
    if (names.length > 128)
      return yield* new AwsCommandError({ reason: "output-limit", exitCode: null });
    return names;
  });
  const refresh = Effect.gen(function* () {
    if (!(yield* enabled)) return yield* getState;
    if (active || refreshing) return { ...(yield* getState), problem: "busy" as const };
    refreshing = true;
    return yield* Effect.gen(function* () {
      const version = yield* run(["--version"]);
      if (version.code !== 0 || !/aws-cli\/2\./.test(version.stdout)) {
        state = { status: "unsupported-cli", profiles: [], activeProfile: null, problem: null };
      } else {
        const names = yield* profiles;
        state = {
          status: "available",
          profiles: names.map(
            (name) =>
              state.profiles.find((profile) => profile.name === name) ?? {
                name,
                state: "unchecked",
                accountId: null,
              },
          ),
          activeProfile: null,
          problem: null,
        };
      }
      yield* emit;
      return yield* getState;
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* warnCommandFailed("refresh", error);
          state = { status: "unavailable", profiles: [], activeProfile: null, problem: "failed" };
          yield* emit;
          return yield* getState;
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          refreshing = false;
        }),
      ),
    );
  });
  const configure = Effect.gen(function* () {
    if (!(yield* enabled) && active) yield* Deferred.succeed(active.cancel, undefined);
  });
  const control = Effect.fn("DesktopAwsCloud.control")(function* (request: DesktopAwsAction) {
    if (request.action === "cancel") {
      if (active?.profile !== request.profileName)
        return { ...(yield* getState), problem: "unknown-profile" as const };
      state = {
        ...state,
        profiles: state.profiles.map((profile) =>
          profile.name === request.profileName ? { ...profile, state: "cancelling" } : profile,
        ),
      };
      yield* Deferred.succeed(active.cancel, undefined);
      yield* emit;
      return yield* getState;
    }
    if (!(yield* enabled)) return yield* getState;
    if (active || refreshing) return { ...(yield* getState), problem: "busy" as const };
    if (
      state.status !== "available" ||
      !state.profiles.some((profile) => profile.name === request.profileName)
    )
      return { ...(yield* getState), problem: "unknown-profile" as const };
    const operation = { profile: request.profileName, cancel: yield* Deferred.make<void>() };
    active = operation;
    state = {
      ...state,
      activeProfile: request.profileName,
      problem: null,
      profiles: state.profiles.map((profile) =>
        profile.name === request.profileName
          ? {
              ...profile,
              state: request.action === "verify" ? "checking" : "signing-in",
              accountId: null,
            }
          : profile,
      ),
    };
    yield* emit;
    const signIn = Effect.gen(function* () {
      if (!(yield* profiles).includes(request.profileName))
        return { state: "failed" as const, accountId: null, problem: "unknown-profile" as const };
      const session = yield* run([
        "configure",
        "get",
        "sso_session",
        "--profile",
        request.profileName,
      ]);
      if (session.code !== 0 || !session.stdout.trim()) {
        const legacy = yield* run([
          "configure",
          "get",
          "sso_start_url",
          "--profile",
          request.profileName,
        ]);
        if (legacy.code !== 0 || !legacy.stdout.trim().startsWith("https://"))
          return { state: "failed" as const, accountId: null, problem: "not-sso" as const };
      }
      if (!(yield* enabled))
        return { state: "cancelled" as const, accountId: null, problem: "cancelled" as const };
      if (request.action === "sign-in") {
        const login = yield* run(["sso", "login", "--profile", request.profileName], false, true);
        if (login.code !== 0)
          return yield* new AwsCommandError({ reason: "exit-code", exitCode: login.code });
      }
      const identity = yield* run([
        "sts",
        "get-caller-identity",
        "--profile",
        request.profileName,
        "--query",
        "Account",
        "--output",
        "json",
      ]);
      const accountId = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.String.check(Schema.isPattern(/^\d{12}$/))),
      )(identity.stdout).pipe(
        Effect.mapError(
          // oxlint-disable-next-line t3code/require-error-cause -- the decode failure echoes CLI output, so only the reason and exit code are kept
          () => new AwsCommandError({ reason: "decode-failed", exitCode: identity.code }),
        ),
      );
      if (identity.code !== 0)
        return yield* new AwsCommandError({ reason: "exit-code", exitCode: identity.code });
      return { state: "ready" as const, accountId, problem: null };
    }).pipe(
      Effect.tapError((error) =>
        warnCommandFailed(request.action === "sign-in" ? "sign-in" : "verify", error),
      ),
      Effect.orElseSucceed(() => ({
        state: "failed" as const,
        accountId: null,
        problem: "failed" as const,
      })),
    );
    yield* Effect.gen(function* () {
      const result = yield* Effect.raceFirst(
        signIn,
        Deferred.await(operation.cancel).pipe(
          Effect.as({
            state: "cancelled" as const,
            accountId: null,
            problem: "cancelled" as const,
          }),
        ),
      );
      state = {
        ...state,
        activeProfile: null,
        problem: result.problem,
        profiles: state.profiles.map((profile) =>
          profile.name === request.profileName
            ? { name: profile.name, state: result.state, accountId: result.accountId }
            : profile,
        ),
      };
      active = null;
      yield* emit;
    }).pipe(Effect.forkIn(scope));
    return yield* getState;
  });
  return DesktopAwsCloud.of({
    getState,
    refresh,
    control,
    configure,
    subscribe: Effect.fn("DesktopAwsCloud.subscribe")(function* (listener) {
      const subscription = yield* PubSub.subscribe(changes).pipe(
        Effect.provideService(Scope.Scope, scope),
      );
      yield* Stream.fromSubscription(subscription).pipe(
        Stream.runForEach(() => getState.pipe(Effect.flatMap(listener))),
        Effect.forkIn(scope),
      );
    }),
  });
});
export const layer = Layer.effect(DesktopAwsCloud, make);
