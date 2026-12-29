// oxlint-disable effecttsgo/node-builtin-import -- the machines are read from real files in a temporary home, never the person's own
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_CLIENT_SETTINGS,
  type DesktopAwsState,
  type DesktopSsmAction,
  type DesktopSsmMachineView,
  type DesktopSsmState,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as Tracer from "effect/Tracer";
import { TestClock } from "effect/testing";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { DesktopAwsCloud } from "../../cloud/DesktopAwsCloud.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import { make } from "./DesktopSsm.ts";
import { SsmConnectionStore } from "./SsmConnectionStore.ts";
import { SsmPortProbe, type SsmPortOutcome } from "./SsmPortProbe.ts";
import { SsmStartSession } from "./SsmStartSession.ts";

const SSH = "/usr/bin/ssh";
const NODE = "mi-0123456789abcdef0";
const INSTANCE = "i-0fedcba9876543210";
const EDITED = [SSH, "-f", "-N", "edited-alias"];
const START = [
  SSH,
  "-f",
  "-N",
  "-o",
  "ControlPersist=no",
  "-o",
  "ConnectTimeout=120",
  "ahrena-tunnel",
];
const STOP = [SSH, "-O", "exit", "ahrena-tunnel"];
const LAB_START = [SSH, "-f", "-N", "-o", "ControlPersist=no", "-o", "ConnectTimeout=120", "lab"];
const LAB_STOP = [SSH, "-O", "exit", "lab"];

const machinesFile = (start: ReadonlyArray<string> = START, cloudProfile = true) =>
  JSON.stringify({
    machines: [
      {
        id: "workstation",
        label: "Workstation",
        port: 14720,
        connection: {
          start: { command: start, timeoutSeconds: 180 },
          stop: { command: STOP },
          ...(cloudProfile
            ? { cloudProfile: { connector: "aws", profile: "ahrena-workstation" } }
            : {}),
          credential: { secret: "never-read" },
        },
      },
    ],
  });

const SSH_CONFIG = "Include ~/.ssh/ahrena-workstation.conf\n";
const INCLUDED = [
  "Host ahrena-workstation ahrena-tunnel",
  `  HostName ${NODE}`,
  "  ProxyCommand ~/.ssh/ahrena-ssm-proxy.sh %h %p ahrena-workstation us-east-1",
  "Host lab",
  `  HostName ${INSTANCE}`,
  "  ProxyCommand aws ssm start-session --target %h --document-name AWS-StartSSHSession --parameters portNumber=%p",
  "",
].join("\n");

const awsState = (status: "valid" | "expired" | "signed-out"): DesktopAwsState => ({
  status: "idle",
  sessions: [
    {
      id: "ahrena-workstation",
      setup: { startUrl: "https://ahrena.awsapps.com/start", region: "us-east-1" },
      status,
      expiresAt: status === "valid" ? "2099-01-01T00:00:00.000Z" : null,
      profiles: [],
      activeProfile: { accountId: "111111111111", roleName: "Admin" },
      problem: null,
    },
  ],
  outOfScope: ["static-keys"],
  flow: null,
  problem: null,
});

interface Script {
  readonly exitCode?: number;
  readonly stderr?: string;
  readonly hang?: boolean;
  readonly onRun?: () => void;
}

function setup(
  options: { readonly session?: "valid" | "expired" | "signed-out"; readonly file?: string } = {},
) {
  const home = NodeFS.mkdtempSync(
    NodePath.join(process.env.TMPDIR ?? NodeOS.tmpdir(), "ssm-machines-"),
  );
  NodeFS.mkdirSync(NodePath.join(home, ".ssh"));
  NodeFS.mkdirSync(NodePath.join(home, ".ahrena-console"));
  const sshConfigPath = NodePath.join(home, ".ssh", "config");
  NodeFS.writeFileSync(sshConfigPath, SSH_CONFIG);
  NodeFS.writeFileSync(NodePath.join(home, ".ssh", "ahrena-workstation.conf"), INCLUDED);
  const machinesPath = NodePath.join(home, ".ahrena-console", "machines.json");
  NodeFS.writeFileSync(machinesPath, options.file ?? machinesFile());

  let aws = awsState(options.session ?? "expired");
  const events: string[] = [];
  const preferred: Array<ReadonlyArray<string>> = [];
  const spawned: Array<{ argv: string[]; options: Record<string, unknown> }> = [];
  const killed: string[] = [];
  const scripts = new Map<string, Script>();
  const probes = new Map<number, SsmPortOutcome>();
  let saves = 0;
  const encoder = new TextEncoder();
  const ran = Promise.withResolvers<void>();

  const cloud = Layer.succeed(
    DesktopAwsCloud,
    DesktopAwsCloud.of({
      getState: Effect.sync(() => aws),
      refresh: Effect.sync(() => aws),
      preferProbeProfiles: (names) => Effect.sync(() => void preferred.push(names)),
      configure: Effect.void,
      subscribe: () => Effect.void,
      profileOf: () => Effect.succeed({ name: "ahrena-workstation", region: "us-east-1" }),
      control: (action) =>
        Effect.sync(() => {
          if (action.action === "sign-in") {
            events.push(`login:${action.sessionId}`);
            aws = awsState("valid");
          }
          return aws;
        }),
    }),
  );
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the machines never open an SSM session; the service requires the tag
  const startSession = Layer.mock(SsmStartSession, {});
  const probe = Layer.succeed(
    SsmPortProbe,
    SsmPortProbe.of({
      probe: (port) => Effect.succeed(probes.get(port) ?? { probe: "outside", holder: null }),
      freePort: Effect.succeed(51234),
    }),
  );
  const store = Layer.succeed(
    SsmConnectionStore,
    SsmConnectionStore.of({
      load: Effect.succeed([]),
      save: () => Effect.sync(() => void (saves += 1)),
    }),
  );
  const environment = Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
    isPackaged: true,
    path: NodePath,
    stateDir: home,
    homeDirectory: home,
    baseDir: home,
    resourcesPath: home,
  } as unknown as DesktopEnvironment.DesktopEnvironment["Service"]); // The service has dozens of members and the SSM service reads only these.
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the real settings service is backed by the desktop store; the test supplies a fixed flag
  const settings = Layer.mock(DesktopClientSettings.DesktopClientSettings, {
    get: Effect.succeedSome({ ...DEFAULT_CLIENT_SETTINGS, cloudConnectionsEnabled: true }),
  });
  const spawner = ChildProcessSpawner.make((command) =>
    Effect.gen(function* () {
      // The spawner hands back an opaque command; the test double reads its standard form.
      const standard = command as unknown as {
        command: string;
        args: ReadonlyArray<string>;
        options: Record<string, unknown>;
      };
      const argv = [standard.command, ...standard.args];
      const key = argv.join(" ");
      events.push(`run:${key}`);
      spawned.push({ argv, options: standard.options });
      yield* Effect.addFinalizer(() => Effect.sync(() => void killed.push(key)));
      const script = scripts.get(key) ?? {};
      script.onRun?.();
      ran.resolve();
      return ChildProcessSpawner.makeHandle({
        pid: ChildProcessSpawner.ProcessId(123),
        stdout: Stream.empty,
        stderr: Stream.make(encoder.encode(script.stderr ?? "")),
        all: Stream.empty,
        exitCode:
          script.hang === true
            ? Effect.never
            : Effect.succeed(ChildProcessSpawner.ExitCode(script.exitCode ?? 0)),
        exitStatus: Effect.never,
        isRunning: Effect.succeed(script.hang === true),
        kill: () => Effect.void,
        stdin: Sink.drain,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      });
    }),
  );
  const dependencies = Layer.mergeAll(
    cloud,
    startSession,
    probe,
    store,
    environment,
    settings,
    NodeServices.layer,
  );
  const open = Effect.gen(function* () {
    const scope = yield* Scope.make();
    const ssm = yield* make({ sshPath: SSH }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provide(dependencies),
      Effect.provideService(Scope.Scope, scope),
    );
    const waiters: Array<{
      readonly test: (state: DesktopSsmState) => boolean;
      readonly done: Deferred.Deferred<void>;
    }> = [];
    yield* ssm.subscribe((state) =>
      Effect.sync(() => {
        for (const waiter of waiters)
          if (waiter.test(state)) Deferred.doneUnsafe(waiter.done, Effect.void);
      }),
    );
    const until = (test: (state: DesktopSsmState) => boolean) =>
      Effect.gen(function* () {
        if (test(yield* ssm.getState)) return;
        const done = yield* Deferred.make<void>();
        waiters.push({ test, done });
        yield* Deferred.await(done);
      });
    return { ssm, scope, until };
  });
  return {
    open,
    /** What the next session probe says: the status, when it ran, and the cached token's end. */
    probeSession: (status: "valid" | "expired", verifiedAt?: string, expiresAt?: string): void => {
      const next = awsState(status);
      aws = {
        ...next,
        sessions: next.sessions.map((entry) => ({
          ...entry,
          ...(verifiedAt === undefined ? {} : { verifiedAt }),
          ...(expiresAt === undefined ? {} : { expiresAt }),
        })),
      };
    },
    preferred,
    events,
    spawned,
    killed,
    scripts,
    probes,
    answerAfterStart: (argv: ReadonlyArray<string> = START) =>
      scripts.set(argv.join(" "), {
        onRun: () => probes.set(14720, { probe: "responding", holder: "ssh" }),
      }),
    ran: ran.promise,
    saves: () => saves,
    rewrite: (text: string) => NodeFS.writeFileSync(machinesPath, text),
    removeFile: () => NodeFS.rmSync(machinesPath),
    sshConfigPath,
    cleanup: Effect.sync(() => NodeFS.rmSync(home, { recursive: true, force: true })),
    home,
  };
}

const machine = (state: DesktopSsmState, id: string): DesktopSsmMachineView | undefined =>
  state.machines?.find((candidate) => candidate.id === id);
const is = (id: string, wanted: string) => (state: DesktopSsmState) =>
  machine(state, id)?.state === wanted;
const jobIs = (id: string, wanted: string) => (state: DesktopSsmState) =>
  machine(state, id)?.job?.state === wanted;
const act = (action: DesktopSsmAction) => action;

const run = <A, E>(
  options: Parameters<typeof setup>[0],
  body: (h: ReturnType<typeof setup>) => Effect.Effect<A, E, Scope.Scope>,
) => {
  const h = setup(options);
  return body(h).pipe(Effect.ensuring(h.cleanup), Effect.provide(NodeServices.layer));
};

describe("#520/AC-1 #521/AC-2 the machines of a refreshed state", () => {
  it.live("#771/AC-4 hands each machine's own profile to the session probe", () =>
    run({ session: "valid" }, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        const state = yield* ssm.refresh;
        assert.include(h.preferred.at(-1) ?? [], "ahrena-workstation");
        assert.deepEqual(
          machine(state, "mj-workstation")?.ports.map((port) => port.localPort),
          [14720],
        );
      }),
    ),
  );

  it.live(
    "#520/AC-1 lists Workstation once, skips its ssh block and lists lab from ssh config",
    () =>
      run({ session: "valid" }, (h) =>
        Effect.gen(function* () {
          const { ssm } = yield* h.open;
          const state = yield* ssm.refresh;
          assert.deepEqual(
            state.machines?.map((entry) => [entry.id, entry.source, entry.port]),
            [
              ["mj-workstation", "machines-json", 14720],
              ["sc-lab", "ssh-config", null],
            ],
          );
          assert.equal(machine(state, "mj-workstation")?.cloud?.sessionId, "ahrena-workstation");
          assert.isNull(machine(state, "sc-lab")?.cloud);
          const shown = JSON.stringify(state);
          for (const secret of [SSH, h.home, "ProxyCommand", "never-read", "ControlPersist"]) {
            assert.notInclude(shown, secret);
          }
          assert.equal(h.spawned.length, 0, "listing runs nothing");
        }),
      ),
  );

  it.live(
    "#520/AC-1 a malformed machines.json lists no machines.json machine and still lists ssh config",
    () =>
      run({ session: "valid", file: "{ not json" }, (h) =>
        Effect.gen(function* () {
          const { ssm } = yield* h.open;
          const state = yield* ssm.refresh;
          assert.deepEqual(
            state.machines?.map((entry) => entry.id),
            ["sc-ahrena-workstation", "sc-lab"],
          );
        }),
      ),
  );
});

describe("#771/AC-1 every port a machine's tunnel forwards", () => {
  const forwarding = (h: ReturnType<typeof setup>) => {
    NodeFS.writeFileSync(
      NodePath.join(h.home, ".ssh", "ahrena-workstation.conf"),
      INCLUDED.replace(
        "  ProxyCommand ~/.ssh",
        "  LocalForward 14720 127.0.0.1:4720\n  LocalForward 18080 127.0.0.1:8080\n  ProxyCommand ~/.ssh",
      ),
    );
  };

  it.live("#771/AC-1 probes each forwarded port, the state staying its own port's", () =>
    run({ session: "valid" }, (h) =>
      Effect.gen(function* () {
        forwarding(h);
        h.probes.set(18080, { probe: "responding", holder: "ssh" });
        const { ssm } = yield* h.open;
        const listed = machine(yield* ssm.refresh, "mj-workstation");
        assert.deepEqual(
          listed?.ports.map((port) => [port.localPort, port.remotePort, port.probe]),
          [
            [14720, 4720, "outside"],
            [18080, 8080, "responding"],
          ],
        );
        assert.equal(listed?.state, "down");
      }),
    ),
  );

  it.live("#771/AC-2 a failed start's lines carry no name of the machine's ssh host", () =>
    run({ session: "valid" }, (h) =>
      Effect.gen(function* () {
        forwarding(h);
        h.scripts.set(START.join(" "), {
          exitCode: 7,
          stderr: "odd: ahrena-workstation via ahrena-tunnel for static-keys\n",
        });
        const { ssm, until } = yield* h.open;
        yield* ssm.refresh;
        yield* ssm.control(act({ action: "start", id: "mj-workstation" }));
        yield* until(jobIs("mj-workstation", "failed"));
        const shown = machine(yield* ssm.getState, "mj-workstation");
        assert.deepEqual(shown?.lastError?.outputTail, ["odd: <host> via <host> for <profile>"]);
      }),
    ),
  );
});

describe("#1073/AC-1 the Workstation from ssh config alone", () => {
  it.live("#1073/AC-1 starts and stops the alias that carries the forwards", () =>
    run({ session: "valid" }, (h) =>
      Effect.gen(function* () {
        h.removeFile();
        NodeFS.writeFileSync(
          NodePath.join(h.home, ".ssh", "ahrena-workstation.conf"),
          [
            "Host ahrena-tunnel",
            "  SessionType none",
            "  ControlPath ~/.ssh/cm-%n",
            "  LocalForward 14720 127.0.0.1:4720",
            "  LocalForward 18080 127.0.0.1:8080",
            "",
            INCLUDED,
          ].join("\n"),
        );
        const { ssm, until } = yield* h.open;
        const listed = machine(yield* ssm.refresh, "sc-ahrena-tunnel");
        assert.equal(listed?.port, 14720);
        assert.deepEqual(
          listed?.ports.map((port) => [port.localPort, port.remotePort]),
          [
            [14720, 4720],
            [18080, 8080],
          ],
        );
        assert.equal(listed?.cloud?.sessionId, "ahrena-workstation");
        h.answerAfterStart();
        yield* ssm.control(act({ action: "start", id: "sc-ahrena-tunnel" }));
        yield* until(jobIs("sc-ahrena-tunnel", "succeeded"));
        yield* ssm.control(act({ action: "stop", id: "sc-ahrena-tunnel" }));
        yield* until(is("sc-ahrena-tunnel", "stopped"));
        assert.deepEqual(
          h.spawned.map((entry) => entry.argv),
          [START, STOP],
        );
      }),
    ),
  );
});

describe("#520/AC-1 a machines.json entry with a refused label", () => {
  it.live("#520/AC-1 lists the other machines and warns with the index, never the label", () => {
    const secretLabel = "label-with-tab\tsentinel-text";
    const [workstation] = (JSON.parse(machinesFile()) as { machines: unknown[] }).machines;
    const file = JSON.stringify({
      machines: [workstation, { id: "lab2", label: secretLabel, port: 14722 }],
    });
    const logged: string[] = [];
    const logger = Logger.make(({ message, logLevel }) => {
      logged.push(JSON.stringify({ logLevel, message }));
    });
    return run({ session: "valid", file }, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        const state = yield* ssm.refresh;
        yield* ssm.refresh;
        assert.deepEqual(
          state.machines?.map((entry) => entry.id),
          ["mj-workstation", "sc-lab"],
        );
        const warnings = logged.filter((line) => line.includes("ssm machines listed"));
        assert.equal(warnings.length, 1, "the same issue is logged once");
        assert.include(warnings[0], "machines-skipped:label");
        assert.include(warnings[0], "[1]");
        assert.notInclude(logged.join("\n"), "sentinel-text");
      }),
    ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
  });

  it.live(
    "#520/AC-1 still logs a machine dropped for the list limit while an entry is skipped",
    () => {
      const [workstation] = (JSON.parse(machinesFile()) as { machines: Array<{ id: string }> })
        .machines;
      const many = Array.from({ length: 65 }, (_, index) => ({
        ...workstation,
        id: `m${index}`,
        port: 15000 + index,
      }));
      const file = JSON.stringify({
        machines: [
          ...many,
          { id: "bad-label", label: "label-with-tab\tsentinel-text", port: 14999 },
        ],
      });
      const logged: string[] = [];
      const logger = Logger.make(({ message, logLevel }) => {
        logged.push(JSON.stringify({ logLevel, message }));
      });
      return run({ session: "valid", file }, (h) =>
        Effect.gen(function* () {
          const { ssm } = yield* h.open;
          yield* ssm.refresh;
          yield* ssm.refresh;
          const warnings = logged.filter((line) => line.includes("ssm machines listed"));
          assert.equal(warnings.length, 1, "the same issue is logged once");
          assert.include(warnings[0], "machines-skipped:label");
          assert.include(warnings[0], "too-many");
          assert.notInclude(logged.join("\n"), "sentinel-text");
        }),
      ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
    },
  );
});

describe("#520/AC-1 a source that stops reading keeps its machines on screen and refuses runs", () => {
  it.live(
    "#520/AC-1 a machines.json that turns invalid keeps its machine listed and refuses its stop until fixed",
    () =>
      run({ session: "valid" }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          h.probes.set(14720, { probe: "responding", holder: "ssh" });
          yield* ssm.refresh;
          h.rewrite("{ not json");
          const listed = yield* ssm.refresh;
          assert.deepEqual(
            listed.machines?.map((entry) => entry.id),
            ["mj-workstation", "sc-lab"],
          );
          assert.equal(machine(listed, "mj-workstation")?.state, "up");
          assert.isTrue(machine(listed, "mj-workstation")?.sourceUnreadable);
          assert.isFalse(machine(listed, "sc-lab")?.sourceUnreadable);
          const refused = yield* ssm.control(act({ action: "stop", id: "mj-workstation" }));
          assert.equal(refused.problem, "not-allowed");
          assert.equal(h.spawned.length, 0, "no run while the file is invalid");

          h.rewrite(machinesFile());
          assert.isFalse(machine(yield* ssm.refresh, "mj-workstation")?.sourceUnreadable);
          yield* ssm.control(act({ action: "stop", id: "mj-workstation" }));
          yield* until(is("mj-workstation", "stopped"));
          assert.deepEqual(
            h.spawned.map((entry) => entry.argv),
            [STOP],
          );
        }),
      ),
  );

  it.live("#520/AC-1 a machines.json that goes missing drops its machines", () =>
    run({ session: "valid" }, (h) =>
      Effect.gen(function* () {
        const { ssm } = yield* h.open;
        yield* ssm.refresh;
        h.removeFile();
        const state = yield* ssm.refresh;
        assert.deepEqual(
          state.machines?.map((entry) => entry.id),
          ["sc-ahrena-workstation", "sc-lab"],
        );
      }),
    ),
  );

  it.live(
    "#521/AC-1 an ssh config that turns unreadable keeps its machine listed and refuses its run, and drops it when missing",
    () =>
      run({ session: "valid" }, (h) =>
        Effect.gen(function* () {
          const { ssm } = yield* h.open;
          yield* ssm.refresh;
          NodeFS.rmSync(h.sshConfigPath);
          NodeFS.mkdirSync(h.sshConfigPath);
          const listed = yield* ssm.refresh;
          assert.include(listed.machines?.map((entry) => entry.id) ?? [], "sc-lab");
          assert.isTrue(machine(listed, "sc-lab")?.sourceUnreadable);
          assert.isFalse(machine(listed, "mj-workstation")?.sourceUnreadable);
          const refused = yield* ssm.control(act({ action: "start", id: "sc-lab" }));
          assert.equal(refused.problem, "not-allowed");
          assert.equal(h.spawned.length, 0, "no run while the config is unreadable");

          NodeFS.rmSync(h.sshConfigPath, { recursive: true });
          const gone = yield* ssm.refresh;
          assert.notInclude(gone.machines?.map((entry) => entry.id) ?? [], "sc-lab");
        }),
      ),
  );
});

describe("#520/AC-3 #520/AC-4 starting and stopping a machine", () => {
  it.live(
    "#520/AC-3 login-and-start runs the login through the seam, then exactly the file's start argv",
    () =>
      run({ session: "expired" }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          const before = yield* ssm.refresh;
          assert.isTrue(machine(before, "mj-workstation")?.actions.loginAndStart);
          h.probes.set(14720, { probe: "responding", holder: "ssh" });
          yield* ssm.control(act({ action: "login-and-start", id: "mj-workstation" }));
          yield* until(jobIs("mj-workstation", "succeeded"));
          assert.deepEqual(h.events, ["login:ahrena-workstation", `run:${START.join(" ")}`]);
          assert.equal((yield* ssm.getState).machines?.[0]?.state, "up");
        }),
      ),
  );

  it.live("#520/AC-3 a linked session that is valid starts without any login", () =>
    run({ session: "valid" }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        h.answerAfterStart();
        yield* ssm.refresh;
        yield* ssm.control(act({ action: "start", id: "mj-workstation" }));
        yield* until(jobIs("mj-workstation", "succeeded"));
        assert.deepEqual(h.events, [`run:${START.join(" ")}`]);
      }),
    ),
  );

  it.live("#520/AC-3 a machine with no linked session starts without a login", () =>
    run({ session: "expired", file: machinesFile(START, false) }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        h.answerAfterStart();
        const state = yield* ssm.refresh;
        assert.isNull(machine(state, "mj-workstation")?.cloud);
        assert.isFalse(machine(state, "mj-workstation")?.actions.loginAndStart);
        yield* ssm.control(act({ action: "start", id: "mj-workstation" }));
        yield* until(jobIs("mj-workstation", "succeeded"));
        assert.deepEqual(h.events, [`run:${START.join(" ")}`]);
      }),
    ),
  );

  it.live(
    "#520/AC-4 #548/AC-3 a failed start takes its reason from the run's own output and shows none of it",
    () =>
      run({ session: "valid" }, (h) =>
        Effect.gen(function* () {
          const spans: Array<Tracer.NativeSpan> = [];
          const tracer = Tracer.make({
            span: (options) => {
              const span = new Tracer.NativeSpan(options);
              spans.push(span);
              return span;
            },
          });
          const { ssm, until } = yield* h.open.pipe(Effect.withTracer(tracer));
          h.scripts.set(START.join(" "), {
            exitCode: 255,
            stderr:
              "An error occurred (TargetNotConnected) when calling StartSession for i-0123456789abcdef0",
          });
          yield* ssm.refresh;
          yield* ssm
            .control(act({ action: "start", id: "mj-workstation" }))
            .pipe(Effect.withTracer(tracer));
          yield* until(jobIs("mj-workstation", "failed"));
          const view = machine(yield* ssm.getState, "mj-workstation");
          assert.equal(view?.state, "failing");
          assert.equal(view?.lastError?.reason, "ssm-agent-offline");
          assert.equal(view?.lastError?.exitCode, 255);
          assert.notInclude(JSON.stringify(view), "TargetNotConnected");
          // The trace names the exit code and the reason, and none of the output they came from.
          const ended = spans.find((span) => span.name === "SsmMachines.commandStep")?.status;
          assert.strictEqual(ended?._tag, "Ended");
          const traced =
            ended?._tag === "Ended" && Exit.isFailure(ended.exit)
              ? String(Cause.squash(ended.exit.cause))
              : "";
          assert.include(traced, "255");
          assert.include(traced, "ssm-agent-offline");
          assert.notInclude(traced, "TargetNotConnected");
        }),
      ),
  );

  it.live("#521/AC-3 an ssh-config machine runs the fixed ssh start and stop with its alias", () =>
    run({ session: "valid" }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        yield* ssm.refresh;
        yield* ssm.control(act({ action: "start", id: "sc-lab" }));
        yield* until(jobIs("sc-lab", "succeeded"));
        assert.equal(machine(yield* ssm.getState, "sc-lab")?.state, "up");
        yield* ssm.control(act({ action: "stop", id: "sc-lab" }));
        yield* until(is("sc-lab", "stopped"));
        assert.deepEqual(
          h.spawned.map((entry) => entry.argv),
          [LAB_START, LAB_STOP],
        );
      }),
    ),
  );

  it.live("#520/AC-4 stop runs the file's stop argv and leaves the machine stopped", () =>
    run({ session: "valid" }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        h.probes.set(14720, { probe: "responding", holder: "ssh" });
        yield* ssm.refresh;
        yield* ssm.control(act({ action: "stop", id: "mj-workstation" }));
        yield* until(is("mj-workstation", "stopped"));
        assert.deepEqual(
          h.spawned.map((entry) => entry.argv),
          [STOP],
        );
      }),
    ),
  );

  it.live(
    "#520/AC-1 the file is read again before a run: an edited command runs, a removed one does not",
    () =>
      run({ session: "valid" }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          yield* ssm.refresh;
          h.answerAfterStart(EDITED);
          h.rewrite(machinesFile(EDITED));
          yield* ssm.control(act({ action: "start", id: "mj-workstation" }));
          yield* until(jobIs("mj-workstation", "succeeded"));
          assert.deepEqual(
            h.spawned.map((entry) => entry.argv),
            [EDITED],
          );

          h.rewrite(JSON.stringify({ machines: [] }));
          const before = h.spawned.length;
          yield* ssm.control(act({ action: "start", id: "mj-workstation" }));
          const state = yield* ssm.getState;
          assert.equal(h.spawned.length, before, "a command removed from the file no longer runs");
          assert.notInclude(state.machines?.map((entry) => entry.id) ?? [], "mj-workstation");
        }),
      ),
  );

  it.live(
    "#520/AC-4 a cancel ends a start that has not finished and releases its process group",
    () =>
      run({ session: "valid" }, (h) =>
        Effect.gen(function* () {
          const { ssm, until } = yield* h.open;
          h.scripts.set(START.join(" "), { hang: true });
          yield* ssm.refresh;
          yield* ssm.control(act({ action: "start", id: "mj-workstation" }));
          yield* until(is("mj-workstation", "starting"));
          yield* Effect.promise(() => h.ran);
          yield* ssm.control(act({ action: "cancel", id: "mj-workstation" }));
          yield* until(jobIs("mj-workstation", "canceled"));
          assert.deepEqual(h.killed, [START.join(" ")]);
        }),
      ),
  );

  it.effect("#520/AC-4 a start past its limit is timed out", () =>
    run({ session: "valid" }, (h) =>
      Effect.gen(function* () {
        const { ssm, until } = yield* h.open;
        h.scripts.set(START.join(" "), { hang: true });
        yield* ssm.refresh;
        yield* ssm.control(act({ action: "start", id: "mj-workstation" }));
        yield* until(is("mj-workstation", "starting"));
        yield* Effect.promise(() => h.ran);
        yield* TestClock.adjust("181 seconds");
        yield* until(jobIs("mj-workstation", "timed-out"));
        assert.equal(machine(yield* ssm.getState, "mj-workstation")?.state, "failing");
      }),
    ),
  );
});

describe("#520/AC-2 a machine is not a saved connection", () => {
  it.live(
    "#520/AC-2 save, update and remove on a machine id are not allowed and write nothing",
    () =>
      run({ session: "valid" }, (h) =>
        Effect.gen(function* () {
          const { ssm } = yield* h.open;
          yield* ssm.refresh;
          const config = {
            kind: "port-forward",
            id: "mj-workstation",
            label: "X",
            sessionId: "ahrena-workstation",
            region: "us-east-1",
            targetId: INSTANCE,
            remotePort: 8080,
          } as const;
          for (const action of [
            act({ action: "save-connection", config }),
            act({ action: "update-connection", config }),
            act({ action: "remove-connection", id: "mj-workstation" }),
          ]) {
            assert.equal((yield* ssm.control(action)).problem, "not-allowed");
          }
          assert.equal(h.saves(), 0);
        }),
      ),
  );
});

const BEFORE_ANY_FAILURE = "1970-01-01T00:00:00.000Z";
const AFTER_ANY_FAILURE = "2099-01-01T00:00:00.000Z";

/** Starts the workstation with a run that fails writing `stderr`, and gives the failed view. */
const failedStart = (h: ReturnType<typeof setup>, stderr: string) =>
  Effect.gen(function* () {
    const { ssm, until } = yield* h.open;
    h.scripts.set(START.join(" "), { exitCode: 255, stderr });
    yield* ssm.refresh;
    yield* ssm.control(act({ action: "start", id: "mj-workstation" }));
    yield* until(jobIs("mj-workstation", "failed"));
    const read = ssm.getState.pipe(Effect.map((state) => machine(state, "mj-workstation")));
    return { read, failed: yield* read };
  });

describe("#771/AC-4 #771/AC-5 a sign-in made outside the card", () => {
  it.live.each([
    { name: "valid", endsInMinutes: 60 },
    { name: "expiring", endsInMinutes: 5 },
  ] as const)(
    "#771/AC-5 a later probe reading the session $name drops the output's expired login",
    ({ name, endsInMinutes }) =>
      run({ session: "valid" }, (h) =>
        Effect.gen(function* () {
          const { read, failed } = yield* failedStart(h, "Token has expired and refresh failed");
          assert.equal(failed?.lastError?.reason, "sso-expired");
          assert.isTrue(failed?.actions.loginAndStart);
          const end = (yield* Clock.currentTimeMillis) + endsInMinutes * 60_000;
          h.probeSession("valid", AFTER_ANY_FAILURE, DateTime.formatIso(DateTime.makeUnsafe(end)));
          const after = yield* read;
          assert.equal(after?.cloud?.state, name);
          assert.equal(after?.state, "down");
          assert.isNull(after?.lastError);
          // The evidence is gone for good: a later check that could not run does not bring it back.
          h.probeSession("valid");
          assert.isNull((yield* read)?.lastError);
        }),
      ),
  );

  it.live("#771/AC-4 a probe that is not after the failure leaves the expired login", () =>
    run({ session: "valid" }, (h) =>
      Effect.gen(function* () {
        const { read, failed } = yield* failedStart(h, "Token has expired and refresh failed");
        for (const verifiedAt of [BEFORE_ANY_FAILURE, failed?.lastError?.at]) {
          h.probeSession("valid", verifiedAt);
          const after = yield* read;
          assert.equal(after?.state, "failing");
          assert.equal(after?.lastError?.reason, "sso-expired");
        }
      }),
    ),
  );

  it.live("#771/AC-4 a later probe leaves any other reason until the next start or stop", () =>
    run({ session: "valid" }, (h) =>
      Effect.gen(function* () {
        const { read } = yield* failedStart(h, "An error occurred (TargetNotConnected)");
        h.probeSession("valid", AFTER_ANY_FAILURE);
        const after = yield* read;
        assert.equal(after?.state, "failing");
        assert.equal(after?.lastError?.reason, "ssm-agent-offline");
      }),
    ),
  );
});
