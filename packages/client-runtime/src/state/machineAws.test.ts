import {
  EnvironmentId,
  WS_METHODS,
  type DesktopAwsState,
  type MachineAwsLogin,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { describe, expect, it } from "@effect/vitest";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";

import {
  AVAILABLE_CONNECTION_STATE,
  type PreparedConnection,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as Persistence from "../platform/persistence.ts";
import type * as RpcSession from "../rpc/session.ts";
import {
  aggregateMachineAwsSessions,
  createMachineAwsEnvironmentAtoms,
  createMachineAwsPortals,
  type MachineAwsEnvironmentInput,
} from "./machineAws.ts";

const PORTAL_HOST = "example-portal.awsapps.com";
const PORTAL_URI = `https://${PORTAL_HOST}/start/#/device?user_code=ABCD-EFGH`;
const FOREIGN_URI = "https://other-portal.awsapps.com/start/#/device?user_code=ABCD-EFGH";
const REMOTE = EnvironmentId.make("environment-remote");
const PRIMARY = EnvironmentId.make("environment-primary");

const IDLE_LOGIN: MachineAwsLogin = {
  state: "idle",
  mode: null,
  startedAt: null,
  endedAt: null,
  timeoutSeconds: 300,
  exitCode: null,
  deviceCode: null,
};

const session = (name: string, state: string, login: unknown = IDLE_LOGIN) => ({
  name,
  kind: "sso-session",
  startUrlHost: PORTAL_HOST,
  region: "us-east-2",
  loginSupported: true,
  state,
  expiresAt: state === "expired" ? "2026-01-01T00:00:00.000Z" : null,
  checkedAt: "2026-01-02T00:00:00.000Z",
  profiles: [{ name: `${name}-admin`, region: "us-east-2" }],
  login,
});

const answer = (sessions: ReadonlyArray<unknown>) => ({
  state: "expired",
  cli: { found: true, version: 2, deviceCodeSupported: true },
  configFile: { status: "ok" },
  sessions,
  outOfScope: [],
});

const runningWith = (verificationUri: string): MachineAwsLogin => ({
  ...IDLE_LOGIN,
  state: "running",
  mode: "device-code",
  startedAt: "2026-01-02T00:00:00.000Z",
  deviceCode: { verificationUri, userCode: "ABCD-EFGH", expiresAt: "2026-01-02T00:05:00.000Z" },
});

const MAC: DesktopAwsState = {
  status: "idle",
  sessions: [
    {
      id: "mac-sso",
      setup: { startUrl: `https://${PORTAL_HOST}/start`, region: "us-east-2" },
      status: "valid",
      expiresAt: null,
      profiles: [],
      activeProfile: null,
      problem: null,
    },
  ],
  outOfScope: [],
  flow: null,
  problem: null,
};

describe("aggregateMachineAwsSessions", () => {
  it("#549/AC-1 lists the Mac's sessions and a connected environment's, each labelled by its machine", () => {
    const portals = createMachineAwsPortals();
    const connector = portals.read(
      REMOTE,
      answer([session("dev", "valid"), session("ops", "expired")]),
    );
    const environments: ReadonlyArray<MachineAwsEnvironmentInput> = [
      { environmentId: PRIMARY, label: "This desktop", isLocal: true, connector },
      { environmentId: REMOTE, label: "Build box", isLocal: false, connector },
    ];

    const rows = aggregateMachineAwsSessions({ local: MAC, environments });

    expect(rows.map((row) => [row.machine, row.name, row.state, row.signInAvailable])).toEqual([
      [{ kind: "local", environmentId: null, label: null }, "mac-sso", "valid", true],
      [{ kind: "environment", environmentId: REMOTE, label: "Build box" }, "dev", "valid", true],
      [{ kind: "environment", environmentId: REMOTE, label: "Build box" }, "ops", "expired", true],
    ]);
    expect(rows[2]?.expiresAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("#1017/AC-1 carries whether each machine's token is refreshable onto its row", () => {
    const portals = createMachineAwsPortals();
    const connector = portals.read(
      REMOTE,
      answer([
        { ...session("dev", "valid"), refreshable: true },
        { ...session("ops", "valid"), refreshable: "yes" },
      ]),
    );
    const local = {
      ...MAC,
      sessions: MAC.sessions.map((entry) => ({ ...entry, refreshable: true })),
    };
    const rows = aggregateMachineAwsSessions({
      local,
      environments: [{ environmentId: REMOTE, label: "Build box", isLocal: false, connector }],
    });
    expect(rows.map((row) => [row.name, row.refreshable])).toEqual([
      ["mac-sso", true],
      ["dev", true],
      ["ops", undefined],
    ]);
  });

  it("#549/AC-1 leaves out an environment it has not read and one that cannot sign in", () => {
    const portals = createMachineAwsPortals();
    const noDeviceCode = portals.read(REMOTE, {
      ...answer([{ ...session("ops", "expired"), loginSupported: false }]),
    });
    const rows = aggregateMachineAwsSessions({
      local: null,
      environments: [
        { environmentId: PRIMARY, label: "Other", isLocal: false, connector: null },
        { environmentId: REMOTE, label: "Build box", isLocal: false, connector: noDeviceCode },
      ],
    });
    expect(rows.map((row) => [row.name, row.signInAvailable])).toEqual([["ops", false]]);
  });

  it("#549/AC-2 shows the code of the sign-in's own answer on the row, from either machine", () => {
    const portals = createMachineAwsPortals();
    portals.read(REMOTE, answer([session("ops", "expired")]));
    const running = portals.read(
      REMOTE,
      answer([session("ops", "expired", { ...IDLE_LOGIN, state: "running", mode: "device-code" })]),
    );
    const signIns = new Map([["ops", portals.judgeLogin(REMOTE, "ops", runningWith(PORTAL_URI))]]);
    const rows = aggregateMachineAwsSessions({
      local: {
        ...MAC,
        status: "signing-in",
        flow: {
          sessionId: "mac-sso",
          step: "device-code",
          deviceCode: {
            userCode: "WXYZ-1234",
            verificationUri: PORTAL_URI,
            expiresAt: "2026-01-02T00:05:00.000Z",
          },
        },
      },
      environments: [
        { environmentId: REMOTE, label: "Build box", isLocal: false, connector: running, signIns },
      ],
    });
    expect(rows.map((row) => [row.name, row.signingIn, row.deviceCode?.userCode])).toEqual([
      ["mac-sso", true, "WXYZ-1234"],
      ["ops", true, "ABCD-EFGH"],
    ]);
  });

  it("#549/AC-2 gives an environment row no code when its sessions answer is all there is", () => {
    const portals = createMachineAwsPortals();
    const running = portals.read(
      REMOTE,
      answer([session("ops", "expired", { ...IDLE_LOGIN, state: "running", mode: "device-code" })]),
    );
    const [row] = aggregateMachineAwsSessions({
      local: null,
      environments: [
        { environmentId: REMOTE, label: "Build box", isLocal: false, connector: running },
      ],
    });
    expect([row?.signingIn, row?.deviceCode]).toEqual([true, null]);
  });
});

describe("createMachineAwsPortals", () => {
  it("#549/AC-2 never reads a device code out of a sessions answer", () => {
    const portals = createMachineAwsPortals();
    const read = portals.read(REMOTE, answer([session("ops", "expired", runningWith(PORTAL_URI))]));
    expect(read?.sessions[0]?.login.state).toBe("running");
    expect(read?.sessions[0]?.login).not.toHaveProperty("deviceCode");
  });

  it("#549/AC-2 drops a sign-in's code whose link is not on the portal learned before it", () => {
    const portals = createMachineAwsPortals();
    portals.read(REMOTE, answer([session("ops", "expired")]));
    const codeOf = (environmentId: typeof REMOTE, verificationUri: string) =>
      portals.judgeLogin(environmentId, "ops", runningWith(verificationUri)).deviceCode;

    expect(codeOf(REMOTE, PORTAL_URI)).not.toBeNull();
    expect(codeOf(REMOTE, FOREIGN_URI)).toBeNull();
    expect(codeOf(PRIMARY, PORTAL_URI)).toBeNull();
  });

  it("#549/AC-2 drops a sign-in's code whose link is off AWS even when the sessions answer named that host", () => {
    const portals = createMachineAwsPortals();
    portals.read(REMOTE, {
      ...answer([session("ops", "expired")]),
      sessions: [{ ...session("ops", "expired"), startUrlHost: "portal.example.com" }],
    });

    const login = portals.judgeLogin(
      REMOTE,
      "ops",
      runningWith("https://portal.example.com/device"),
    );
    expect(login.deviceCode).toBeNull();
  });

  it("#549/AC-2 drops a sign-in's code for a session it never read", () => {
    const portals = createMachineAwsPortals();
    expect(portals.judgeLogin(REMOTE, "ops", runningWith(PORTAL_URI)).deviceCode).toBeNull();
  });

  it.effect(
    "#549/AC-2 fails the query when an answer cannot be projected, never passing it raw",
    () =>
      Effect.gen(function* () {
        const portals = createMachineAwsPortals();
        const refused = yield* Effect.exit(portals.project(REMOTE, { state: "weird" }));
        expect(Exit.isFailure(refused) && Cause.hasDies(refused.cause)).toBe(true);
        const kept = yield* portals.project(REMOTE, answer([session("ops", "valid")]));
        expect(kept.sessions[0]?.name).toBe("ops");
      }),
  );
});

/**
 * A connected environment that answers `machineAws.sessions` with `sessionsAnswer`, read through
 * the same atoms the desktop mounts.
 */
const makeFakeEnvironment = Effect.fn("TestMachineAws.makeFakeEnvironment")(function* (
  environmentId: EnvironmentId,
  sessionsAnswer: unknown,
) {
  const session = {
    client: { [WS_METHODS.machineAwsSessions]: () => Effect.succeed(sessionsAnswer) },
    // The fake answers only machineAws.sessions, the one method these atoms call on the session's client.
  } as unknown as RpcSession.RpcSession;
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new PrimaryConnectionTarget({
      environmentId,
      label: environmentId,
      httpBaseUrl: "https://aws.example.test",
      wsBaseUrl: "wss://aws.example.test",
    }),
    state: yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      desired: true,
      network: "online",
      phase: "connected",
      attempt: 1,
      generation: 1,
    }),
    session: yield* SubscriptionRef.make(Option.some(session)),
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
  const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (_id, effect) =>
    Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const followStream: EnvironmentRegistry.EnvironmentRegistry["Service"]["followStream"] = (
    _id,
    stream,
  ) => Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
  const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
    run,
    followStream,
    // The atoms reach the registry only through run and followStream.
  } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
  const registry = AtomRegistry.make();
  yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
  const atoms = createMachineAwsEnvironmentAtoms(
    Atom.runtime(
      Layer.mergeAll(
        Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
        Layer.succeed(
          Persistence.EnvironmentCacheStore,
          {} as Persistence.EnvironmentCacheStore["Service"],
        ),
      ),
    ),
  );
  const readSessions = Stream.runHead(
    AtomRegistry.toStream(registry, atoms.sessions({ environmentId, input: {} })).pipe(
      Stream.filter(AsyncResult.isSuccess),
    ),
  ).pipe(Effect.map(Option.getOrThrow));
  return { atoms, readSessions };
});

describe("createMachineAwsEnvironmentAtoms", () => {
  it.effect(
    "#549/AC-1 reads a connected environment's sessions and lists them beside the Mac's, labelled by machine",
    () =>
      Effect.gen(function* () {
        const { readSessions } = yield* makeFakeEnvironment(
          REMOTE,
          answer([session("dev", "valid"), session("ops", "expired")]),
        );

        const read = yield* readSessions;
        const rows = aggregateMachineAwsSessions({
          local: MAC,
          environments: [
            { environmentId: REMOTE, label: "Build box", isLocal: false, connector: read.value },
          ],
        });

        expect(
          rows.map((row) => [row.machine.kind, row.machine.label, row.name, row.state]),
        ).toEqual([
          ["local", null, "mac-sso", "valid"],
          ["environment", "Build box", "dev", "valid"],
          ["environment", "Build box", "ops", "expired"],
        ]);
      }),
  );

  it.effect(
    "#549/AC-2 shows a sign-in's code only once a sessions answer from the environment named its portal",
    () =>
      Effect.gen(function* () {
        const { atoms, readSessions } = yield* makeFakeEnvironment(
          REMOTE,
          answer([session("ops", "expired")]),
        );
        const codeOf = (verificationUri: string) =>
          atoms.portals.judgeLogin(REMOTE, "ops", runningWith(verificationUri)).deviceCode;

        expect(codeOf(PORTAL_URI)).toBeNull();
        yield* readSessions;
        expect(codeOf(PORTAL_URI)).not.toBeNull();
        expect(codeOf(FOREIGN_URI)).toBeNull();
      }),
  );
});
