import { DesktopAwsRegion } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { ChildProcess } from "effect/process";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as DesktopShellEnvironment from "../shell/DesktopShellEnvironment.ts";
import { SAFE_CLI_NAME } from "./AwsConfig.ts";

const VERSION_TIMEOUT = Duration.seconds(10);
const PROBE_TIMEOUT = Duration.seconds(15);
/** How long AWS accepts a device code; the CLI does not report it. */
export const DEVICE_CODE_LIFETIME = Duration.minutes(10);
/** Past the code's lifetime, so the CLI reports the lapse itself; this only stops a login that hangs. */
const LOGIN_TIMEOUT = Duration.sum(DEVICE_CODE_LIFETIME, Duration.seconds(30));
const KILL_GRACE = Duration.seconds(3);
const MAX_URI_CHARS = 2048;
/** The first CLI that has `--use-device-code`. */
const DEVICE_CODE_MINOR = 22;

export interface CliInput {
  readonly args: ReadonlyArray<string>;
  readonly timeout: Duration.Input;
  /** Called with each piece of stdout as it arrives; the text is the caller's to inspect, not to keep. */
  readonly onStdout?: (text: string) => Effect.Effect<void>;
}

export interface CliResult {
  /** `null` when the process never ran to an exit: it could not start, or the timeout ended it. */
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export class AwsCliProcess extends Context.Service<
  AwsCliProcess,
  { readonly run: (input: CliInput) => Effect.Effect<CliResult> }
>()("@t3tools/desktop/cloud/AwsCli/AwsCliProcess") {}

export interface AwsCliInfo {
  readonly state: "ready" | "missing" | "unsupported";
  readonly deviceCode: boolean;
}
export type AwsProbeResult = "ok" | "expired" | "unknown";
export interface AwsProbe {
  readonly result: AwsProbeResult;
  readonly accountId: string | null;
}
export interface AwsDeviceCode {
  readonly userCode: string;
  readonly verificationUri: string;
}
export type AwsLoginOutcome = "succeeded" | "failed" | "timed-out";
export interface AwsLoginTarget {
  readonly kind: "sso-session" | "legacy";
  readonly name: string;
}

export const parseAwsVersion = (text: string): { major: number; minor: number } | null => {
  const found = /aws-cli\/(\d+)\.(\d+)/.exec(text);
  return found === null ? null : { major: Number(found[1]), minor: Number(found[2]) };
};

const isAwsRegion = Schema.is(DesktopAwsRegion);
const DEVICE_HOST = /^device\.sso\.([^.]+)\.amazonaws\.com(\.cn)?$/;
const SIGNIN_HOST = /^([^.]+)\.signin\.aws$/;
const PORTAL_HOST = /^[^.]+(\.[^.]+)*\.awsapps\.com$/;

/**
 * Hosts AWS runs the device authorization on: the region's device page, its sign-in host, the
 * Identity Center portal. Other amazonaws.com names (S3 websites, API gateways, load balancers)
 * can be published by anyone, so they are not accepted.
 */
const isDeviceAuthorizationHost = (hostname: string): boolean => {
  const region = DEVICE_HOST.exec(hostname)?.[1] ?? SIGNIN_HOST.exec(hostname)?.[1];
  return region === undefined ? PORTAL_HOST.test(hostname) : isAwsRegion(region);
};

/** The link the login asks the person to open: https, no credentials, no port, on an AWS host. */
export const acceptVerificationUri = (raw: string): string | null => {
  if (raw.length > MAX_URI_CHARS) return null;
  const url = Option.getOrNull(Option.liftThrowable((value: string) => new URL(value))(raw));
  if (url === null) return null;
  const plain = url.protocol === "https:" && url.username === "" && url.password === "";
  return plain && url.port === "" && isDeviceAuthorizationHost(url.hostname) ? raw : null;
};

const USER_CODE = /\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/;
const LINK = /https:\/\/[^\s"'<>]+/g;

/** The device link and code the login prints; `null` until both have been printed. */
export const extractDeviceCode = (text: string): AwsDeviceCode | null => {
  const code = USER_CODE.exec(text.replace(LINK, ""));
  if (code === null) return null;
  for (const match of text.matchAll(LINK)) {
    const accepted = acceptVerificationUri(match[0].replace(/[.,;)]+$/, ""));
    if (accepted !== null) return { userCode: code[0], verificationUri: accepted };
  }
  return null;
};

export interface AwsExecutableLookup {
  readonly platform: NodeJS.Platform;
  readonly path: string | undefined;
  readonly pathExt: string | undefined;
  readonly isFile: (candidate: string) => Effect.Effect<boolean>;
}

const WINDOWS_ABSOLUTE = /^([a-zA-Z]:[\\/]|\\\\[^\\/])/;
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/**
 * The absolute path `aws` resolves to on the given PATH, or `null`. Relative and empty entries
 * are skipped: they resolve against the working directory, which a repository can fill.
 */
export const resolveAwsExecutable = Effect.fn("AwsCli.resolveAwsExecutable")(function* (
  lookup: AwsExecutableLookup,
) {
  const windows = lookup.platform === "win32";
  const separator = windows ? "\\" : "/";
  const extensions = windows
    ? (lookup.pathExt ?? DEFAULT_PATHEXT).split(";").filter((ext) => ext.startsWith("."))
    : [""];
  for (const raw of (lookup.path ?? "").split(windows ? ";" : ":")) {
    const entry = windows ? raw.replace(/^"(.*)"$/, "$1") : raw;
    const absolute = windows ? WINDOWS_ABSOLUTE.test(entry) : entry.startsWith("/");
    if (!absolute) continue;
    const directory = entry.replace(/[\\/]+$/, "");
    for (const extension of extensions) {
      const candidate = `${directory}${separator}aws${extension.toLowerCase()}`;
      if (yield* lookup.isFile(candidate)) return candidate;
    }
  }
  return null;
});

export const loginArgv = (
  target: AwsLoginTarget,
  deviceCode: boolean,
): ReadonlyArray<string> | null => {
  if (!SAFE_CLI_NAME.test(target.name)) return null;
  const selector = target.kind === "sso-session" ? "--sso-session" : "--profile";
  const base = ["sso", "login", selector, target.name];
  return deviceCode ? [...base, "--use-device-code", "--no-browser"] : base;
};

const EXPIRED_ON_STDERR = [
  /token (has )?expired/i,
  /token .* (is )?expired/i,
  /error loading sso token/i,
  /sso session .*(expired|invalid)/i,
  /unauthorizedexception/i,
  /refresh failed/i,
  /expiredtoken/i,
];
const CODE_LAPSED_ON_STDERR = [/expired/i, /timed? ?out/i];
const ACCOUNT_ONLY = Schema.Struct({ Account: Schema.String });
const decodeAccount = Schema.decodeUnknownOption(ACCOUNT_ONLY);
const ACCOUNT_ID = /^\d{12}$/;

/** Only the exit code and stderr decide; stdout is read for the account id and dropped. */
export const classifyProbe = (result: CliResult): AwsProbe => {
  if (result.exitCode === 0) {
    const parsed = Option.liftThrowable((text: string): unknown => JSON.parse(text))(result.stdout);
    const account = Option.flatMap(parsed, decodeAccount);
    const id =
      Option.isSome(account) && ACCOUNT_ID.test(account.value.Account)
        ? account.value.Account
        : null;
    return { result: "ok", accountId: id };
  }
  const expired = result.exitCode !== null && EXPIRED_ON_STDERR.some((p) => p.test(result.stderr));
  return { result: expired ? "expired" : "unknown", accountId: null };
};

/**
 * What the row shows: the probe says whether it works, the cache file whether it ever did and, when
 * the probe could not tell, whether its token's end has passed.
 */
export const sessionStateOf = (
  probe: AwsProbeResult | null,
  hasCache: boolean,
  cacheEnded = false,
): "valid" | "expired" | "never" | "unknown" => {
  if (probe === "ok") return "valid";
  if (probe === "expired") return hasCache ? "expired" : "never";
  if (hasCache && cacheEnded) return "expired";
  if (probe === "unknown") return "unknown";
  return hasCache ? "unknown" : "never";
};

export class AwsCli extends Context.Service<
  AwsCli,
  {
    readonly detect: Effect.Effect<AwsCliInfo>;
    readonly probe: (profile: string) => Effect.Effect<AwsProbe>;
    readonly login: (input: {
      readonly target: AwsLoginTarget;
      readonly deviceCode: boolean;
      readonly onDeviceCode: (code: AwsDeviceCode) => Effect.Effect<void>;
    }) => Effect.Effect<AwsLoginOutcome>;
  }
>()("@t3tools/desktop/cloud/AwsCli") {}

export const makeAwsCli = (cli: AwsCliProcess["Service"]): AwsCli["Service"] => ({
  detect: Effect.gen(function* () {
    const ran = yield* cli.run({ args: ["--version"], timeout: VERSION_TIMEOUT });
    const version = parseAwsVersion(`${ran.stdout}\n${ran.stderr}`);
    if (version === null) return { state: "missing", deviceCode: false } satisfies AwsCliInfo;
    if (version.major < 2) return { state: "unsupported", deviceCode: false } satisfies AwsCliInfo;
    const deviceCode = version.major > 2 || version.minor >= DEVICE_CODE_MINOR;
    return { state: "ready", deviceCode } satisfies AwsCliInfo;
  }).pipe(Effect.withSpan("AwsCli.detect")),
  probe: Effect.fn("AwsCli.probe")(function* (profile: string) {
    if (!SAFE_CLI_NAME.test(profile))
      return { result: "unknown", accountId: null } satisfies AwsProbe;
    const ran = yield* cli.run({
      args: ["sts", "get-caller-identity", "--profile", profile, "--output", "json"],
      timeout: PROBE_TIMEOUT,
    });
    return classifyProbe(ran);
  }),
  login: Effect.fn("AwsCli.login")(function* (input) {
    const args = loginArgv(input.target, input.deviceCode);
    if (args === null) return "failed" satisfies AwsLoginOutcome;
    const printed = yield* Ref.make("");
    const published = yield* Ref.make(false);
    const publishedAt = yield* Ref.make<number | null>(null);
    const onStdout = Effect.fn("AwsCli.login.stdout")(function* (text: string) {
      if (yield* Ref.get(published)) return;
      const so_far = yield* Ref.updateAndGet(printed, (before) => `${before}${text}`.slice(-8192));
      const code = extractDeviceCode(so_far);
      if (code === null) return;
      yield* Ref.set(published, true);
      yield* Ref.set(publishedAt, yield* Clock.currentTimeMillis);
      yield* input.onDeviceCode(code);
    });
    const ran = yield* cli.run({ args, timeout: LOGIN_TIMEOUT, onStdout });
    if (ran.timedOut) return "timed-out" satisfies AwsLoginOutcome;
    if (ran.exitCode === 0) return "succeeded" satisfies AwsLoginOutcome;
    const shownAt = yield* Ref.get(publishedAt);
    const now = yield* Clock.currentTimeMillis;
    const lapsed = shownAt !== null && now - shownAt >= Duration.toMillis(DEVICE_CODE_LIFETIME);
    const reported = CODE_LAPSED_ON_STDERR.some((pattern) => pattern.test(ran.stderr));
    return (lapsed || reported ? "timed-out" : "failed") satisfies AwsLoginOutcome;
  }),
});

const processEnvironment = { AWS_PAGER: "", AWS_EC2_METADATA_DISABLED: "true" } as const;

/** Looks `aws` up on the PATH the desktop took from the login shell, once discovery has run. */
const locateAws = Effect.fn("AwsCli.locateAws")(function* (fileSystem: FileSystem.FileSystem) {
  const environment = yield* HostProcess.Environment;
  return yield* resolveAwsExecutable({
    platform: yield* HostProcess.Platform,
    path: environment.PATH,
    pathExt: environment.PATHEXT,
    isFile: (candidate) =>
      fileSystem.stat(candidate).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.orElseSucceed(() => false), // Missing or unreadable means this entry has no aws.
      ),
  });
});

const notRun = (): CliResult => ({ exitCode: null, stdout: "", stderr: "", timedOut: false });

/** Runs the `aws` found at an absolute path on the login shell's PATH, never one named bare. */
const makeLayerProcess = (locate: Effect.Effect<string | null>) =>
  Layer.effect(
    AwsCliProcess,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const shell = yield* DesktopShellEnvironment.DesktopShellEnvironment;
      const run = Effect.fn("AwsCliProcess.run")(
        function* (input: CliInput) {
          yield* shell.awaitDiscovery;
          const executable = yield* locate;
          if (executable === null) {
            yield* Effect.logWarning("The aws process could not run.", {
              operation: input.args[0] ?? "unknown",
              failure: "NotFound",
            });
            return notRun();
          }
          const child = yield* spawner.spawn(
            ChildProcess.make(executable, input.args, {
              stdin: "ignore",
              env: processEnvironment,
              extendEnv: true,
              killSignal: "SIGTERM",
              forceKillAfter: KILL_GRACE,
            }),
          );
          const out = yield* Ref.make("");
          const collect = Effect.fn("AwsCliProcess.stdout")(function* (text: string) {
            yield* Ref.update(out, (before) => (before.length > 65536 ? before : before + text));
            if (input.onStdout !== undefined) yield* input.onStdout(text);
          });
          const [, stderr, exit] = yield* Effect.all(
            [
              child.stdout.pipe(Stream.decodeText(), Stream.runForEach(collect)),
              child.stderr.pipe(Stream.decodeText(), Stream.mkString),
              child.exitCode,
            ],
            { concurrency: "unbounded" },
          );
          return {
            exitCode: Number(exit),
            stdout: yield* Ref.get(out),
            stderr: stderr.slice(0, 16384),
            timedOut: false,
          } satisfies CliResult;
        },
        Effect.scoped,
        (self, input) =>
          self.pipe(
            Effect.timeoutOption(input.timeout),
            Effect.map(
              Option.getOrElse((): CliResult => ({
                exitCode: null,
                stdout: "",
                stderr: "",
                timedOut: true,
              })),
            ),
            Effect.tapError((error) =>
              Effect.logWarning("The aws process could not run.", {
                operation: input.args[0] ?? "unknown",
                failure: error._tag,
                code: error.reason._tag,
              }),
            ),
            Effect.orElseSucceed(notRun),
          ),
      );
      return { run };
    }),
  );

export const makeLayer = (locate: Effect.Effect<string | null>) =>
  Layer.effect(
    AwsCli,
    Effect.gen(function* () {
      return makeAwsCli(yield* AwsCliProcess);
    }),
  ).pipe(Layer.provide(makeLayerProcess(locate)));

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return makeLayer(locateAws(fileSystem));
  }),
);
