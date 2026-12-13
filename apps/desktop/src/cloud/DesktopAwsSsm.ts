import {
  DesktopSsmNode,
  ExecutionEnvironmentDescriptor,
  type DesktopSsmAction,
  type DesktopSsmContext,
  type DesktopSsmState,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as Schedule from "effect/Schedule";
import * as HttpClient from "effect/http/HttpClient";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Net from "@t3tools/shared/Net";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";

class SsmError extends Schema.TaggedError<SsmError>()("SsmError", {
  problem: Schema.Literals(["identity-mismatch", "unavailable", "no-server"]),
}) {}
export class DesktopAwsSsm extends Context.Service<
  DesktopAwsSsm,
  {
    readonly getState: Effect.Effect<DesktopSsmState>;
    readonly control: (action: DesktopSsmAction) => Effect.Effect<DesktopSsmState>;
    readonly configure: Effect.Effect<void>;
    readonly subscribe: (
      listener: (state: DesktopSsmState) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/cloud/DesktopAwsSsm") {}

const Page = Schema.Struct({
  nodes: Schema.Array(DesktopSsmNode).check(Schema.isMaxLength(50)),
  nextToken: Schema.NullOr(Schema.String.check(Schema.isMaxLength(8192))),
});
const decodePage = Schema.decodeEffect(Schema.fromJsonString(Page));
const decodeAccount = Schema.decodeEffect(Schema.fromJsonString(Schema.String));
const isSsmError = Schema.is(SsmError);

const make = Effect.gen(function* () {
  const settings = yield* DesktopClientSettings.DesktopClientSettings;
  const shell = yield* DesktopShellEnvironment.DesktopShellEnvironment;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const net = yield* Net.NetService;
  const http = yield* HttpClient.HttpClient;
  const scope = yield* Scope.Scope;
  const changes = yield* PubSub.sliding<void>(1);
  let state: DesktopSsmState = {
    phase: "idle",
    context: null,
    nodes: [],
    truncated: false,
    tunnel: null,
    problem: null,
  };
  let active: Deferred.Deferred<void> | null = null;
  const knownTargets = new Map<string, string>();
  const enabled = settings.get.pipe(
    Effect.map((value) => Option.isSome(value) && value.value.cloudConnectionsEnabled),
    Effect.orElseSucceed(() => false),
  );
  const getState = Effect.sync(() => state);
  const emit = PubSub.publish(changes, undefined).pipe(Effect.asVoid);
  const unavailable = () => new SsmError({ problem: "unavailable" });
  const command = (args: readonly string[]) =>
    ChildProcess.make("aws", args, {
      stdin: "ignore",
      extendEnv: true,
      env: { AWS_PAGER: "", AWS_CLI_AUTO_PROMPT: "off" },
      forceKillAfter: "2 seconds",
    });
  const run = Effect.fn("DesktopAwsSsm.run")(function* (args: readonly string[]) {
    return yield* Effect.scoped(
      Effect.gen(function* () {
        yield* shell.awaitDiscovery;
        const child = yield* spawner.spawn(command(args));
        let bytes = 0;
        const [output, , code] = yield* Effect.all(
          [
            child.stdout.pipe(
              Stream.mapEffect((chunk) => {
                bytes += chunk.length;
                return bytes > 65_536 ? Effect.fail(unavailable()) : Effect.succeed(chunk);
              }),
              Stream.decodeText(),
              Stream.mkString,
            ),
            child.stderr.pipe(Stream.runDrain),
            child.exitCode,
          ],
          { concurrency: "unbounded" },
        );
        if (Number(code) !== 0) return yield* unavailable();
        return output;
      }),
    ).pipe(Effect.timeout("20 seconds"), Effect.mapError(unavailable));
  });
  const flags = (context: DesktopSsmContext) => [
    "--profile",
    context.profileName,
    "--region",
    context.region,
  ];
  const verify = Effect.fn("DesktopAwsSsm.verify")(function* (context: DesktopSsmContext) {
    const output = yield* run([
      "sts",
      "get-caller-identity",
      ...flags(context),
      "--query",
      "Account",
      "--output",
      "json",
    ]);
    const account = yield* decodeAccount(output).pipe(Effect.mapError(unavailable));
    if (account !== context.accountId) return yield* new SsmError({ problem: "identity-mismatch" });
  });
  const discover = Effect.fn("DesktopAwsSsm.discover")(function* (context: DesktopSsmContext) {
    yield* verify(context);
    const nodes: Array<typeof DesktopSsmNode.Type> = [];
    let token: string | null = null;
    const seen = new Set<string>();
    for (let page = 0; page < 5; page++) {
      const output: string = yield* run([
        "ssm",
        "describe-instance-information",
        ...flags(context),
        "--max-items",
        "50",
        "--page-size",
        "50",
        "--query",
        "{nodes:InstanceInformationList[].{id:InstanceId,status:PingStatus,platform:PlatformType},nextToken:NextToken}",
        "--output",
        "json",
        ...(token ? ["--starting-token", token] : []),
      ]);
      const result: typeof Page.Type = yield* decodePage(output).pipe(Effect.mapError(unavailable));
      nodes.push(...result.nodes);
      token = result.nextToken;
      if (!token) break;
      if (seen.has(token)) return yield* unavailable();
      seen.add(token);
    }
    state = {
      ...state,
      phase: "available",
      nodes: [...new Map(nodes.map((node) => [node.id, node])).values()],
      truncated: token !== null,
    };
  });
  const descriptor = Effect.fn("DesktopAwsSsm.descriptor")(function* (httpBaseUrl: string) {
    const response = yield* http.get(`${httpBaseUrl}/.well-known/t3/environment`);
    if (response.status !== 200) return yield* new SsmError({ problem: "no-server" });
    return yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(ExecutionEnvironmentDescriptor)),
    );
  });
  const connect = Effect.fn("DesktopAwsSsm.connect")(function* (
    request: Extract<DesktopSsmAction, { action: "connect" }>,
  ) {
    yield* verify(request.context);
    const online = yield* run([
      "ssm",
      "describe-instance-information",
      ...flags(request.context),
      "--filters",
      `Key=InstanceIds,Values=${request.instanceId}`,
      "--max-items",
      "50",
      "--query",
      "{nodes:InstanceInformationList[].{id:InstanceId,status:PingStatus,platform:PlatformType},nextToken:NextToken}",
      "--output",
      "json",
    ]);
    const current = yield* decodePage(online).pipe(Effect.mapError(unavailable));
    if (!current.nodes.some((node) => node.id === request.instanceId && node.status === "Online"))
      return yield* unavailable();
    const targetKey = `${request.context.profileName}:${request.context.accountId}:${request.context.region}:${request.instanceId}:${request.remotePort}`;
    const expectedId = request.expectedEnvironmentId ?? knownTargets.get(targetKey);
    const port = yield* net.reserveLoopbackPort();
    const httpBaseUrl = `http://127.0.0.1:${port}`;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const listening = yield* Deferred.make<void>();
        const child = yield* spawner.spawn(
          command([
            "ssm",
            "start-session",
            ...flags(request.context),
            "--target",
            request.instanceId,
            "--document-name",
            "AWS-StartPortForwardingSession",
            "--parameters",
            `{"portNumber":["${request.remotePort}"],"localPortNumber":["${port}"]}`,
          ]),
        );
        let pending = "";
        const output = child.stdout.pipe(
          Stream.decodeText(),
          Stream.runForEach((chunk) => {
            pending = (pending + chunk).slice(-4096);
            return pending.includes(`Port ${port} opened for sessionId`)
              ? Deferred.succeed(listening, undefined).pipe(Effect.asVoid)
              : Effect.void;
          }),
        );
        const exit = Effect.raceFirst(
          child.exitCode.pipe(Effect.andThen(Effect.fail(unavailable()))),
          Effect.all([output, child.stderr.pipe(Stream.runDrain)], {
            concurrency: "unbounded",
          }).pipe(Effect.andThen(Effect.never)),
        );
        return yield* Effect.raceFirst(
          exit,
          Effect.gen(function* () {
            yield* Deferred.await(listening).pipe(
              Effect.timeout("30 seconds"),
              Effect.mapError(unavailable),
            );
            const found = yield* descriptor(httpBaseUrl).pipe(
              Effect.retry(Schedule.spaced("500 millis")),
              Effect.timeout("20 seconds"),
              Effect.mapError(() => new SsmError({ problem: "no-server" })),
            );
            if (expectedId && found.environmentId !== expectedId)
              return yield* new SsmError({ problem: "identity-mismatch" });
            knownTargets.set(targetKey, found.environmentId);
            state = {
              ...state,
              phase: "ready",
              tunnel: {
                instanceId: request.instanceId,
                httpBaseUrl,
                environmentId: found.environmentId,
                label: found.label,
              },
            };
            yield* emit;
            return yield* Effect.never;
          }),
        );
      }),
    );
  });
  const configure = Effect.gen(function* () {
    if (!(yield* enabled) && active) yield* Deferred.succeed(active, undefined);
  });
  const control = Effect.fn("DesktopAwsSsm.control")(function* (request: DesktopSsmAction) {
    if (request.action === "disconnect") {
      if (active) {
        state = { ...state, phase: "stopping" };
        yield* Deferred.succeed(active, undefined);
        yield* emit;
      }
      return state;
    }
    if (!(yield* enabled)) return { ...state, problem: "disabled" as const };
    if (platform === "win32") return { ...state, problem: "unsupported" as const };
    if (active) return { ...state, problem: "busy" as const };
    if (
      request.action === "connect" &&
      (state.context?.profileName !== request.context.profileName ||
        state.context.accountId !== request.context.accountId ||
        state.context.region !== request.context.region ||
        !state.nodes.some((node) => node.id === request.instanceId && node.status === "Online"))
    )
      return { ...state, problem: "unavailable" as const };
    const cancelled = yield* Deferred.make<void>();
    active = cancelled;
    state = {
      ...state,
      phase: request.action === "discover" ? "discovering" : "connecting",
      context: request.context,
      tunnel: null,
      problem: null,
      ...(request.action === "discover" ? { nodes: [], truncated: false } : {}),
    };
    yield* emit;
    yield* Effect.gen(function* () {
      const outcome = yield* Effect.raceFirst(
        (request.action === "discover" ? discover(request.context) : connect(request)).pipe(
          Effect.as("done" as const),
        ),
        Deferred.await(cancelled).pipe(Effect.as("stopped" as const)),
      ).pipe(
        Effect.catch((error) =>
          Effect.succeed(isSsmError(error) ? error.problem : ("unavailable" as const)),
        ),
      );
      if (outcome !== "done")
        state = {
          ...state,
          phase: outcome === "stopped" ? "available" : "failed",
          tunnel: null,
          problem: outcome,
        };
      active = null;
      yield* emit;
    }).pipe(Effect.forkIn(scope));
    return state;
  });
  return DesktopAwsSsm.of({
    getState,
    control,
    configure,
    subscribe: Effect.fn("DesktopAwsSsm.subscribe")(function* (listener) {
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
export const layer = Layer.effect(DesktopAwsSsm, make);
