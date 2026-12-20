// oxlint-disable-next-line effecttsgo/node-builtin-import -- the proxy is a short-lived Node process with no Effect runtime
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- pure path joining
import * as NodePath from "node:path";
import * as NodeNet from "node:net";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { pluginArguments, startSessionEnvironment } from "../SsmTunnelSpec.ts";
import {
  MAX_LINE_BYTES,
  SsmProxyRequest,
  decodeResponseLine,
  encodeRequestLine,
  type SsmProxyRefusal,
} from "./SsmProxyProtocol.ts";
import { verifyDirectory } from "./SsmProxySocket.ts";

/** A sign-in can take 300 s in the app; the proxy waits a little longer than that. */
const REPLY_TIMEOUT_MS = 330_000;

const EXIT_REFUSED = 1;
const EXIT_NOT_RUNNING = 2;
const EXIT_UNSAFE_DIRECTORY = 3;
const EXIT_USAGE = 64;

export type AgentAnswer =
  | { readonly kind: "line"; readonly line: string }
  | { readonly kind: "unreachable" };

export interface SsmProxyDeps {
  readonly uid: number;
  readonly socketPath: string;
  readonly pluginPath: string;
  readonly baseEnv: Readonly<Record<string, string | undefined>>;
  readonly ask: (socketPath: string, line: string) => Promise<AgentAnswer>;
  readonly runPlugin: (
    command: string,
    args: ReadonlyArray<string>,
    env: Readonly<Record<string, string>>,
  ) => Promise<number>;
  readonly stderr: (text: string) => void;
}

/** Sends one line and reads one line back; any failure to reach the app is `unreachable`. */
export const askAgent = (socketPath: string, line: string): Promise<AgentAnswer> =>
  new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const socket = NodeNet.createConnection(socketPath);
    const finish = (answer: AgentAnswer) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(REPLY_TIMEOUT_MS, () => finish({ kind: "unreachable" }));
    socket.on("error", () => finish({ kind: "unreachable" }));
    socket.on("connect", () => socket.write(line));
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_LINE_BYTES) return finish({ kind: "unreachable" });
      const text = Buffer.concat(chunks).toString("utf8");
      const end = text.indexOf("\n");
      if (end >= 0) finish({ kind: "line", line: text.slice(0, end) });
    });
    socket.on("close", () => finish({ kind: "unreachable" }));
  });

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** Runs the plugin with the grant in its environment and returns its exit code. */
export const makePluginRunner =
  (stdio: "inherit" | "ignore"): SsmProxyDeps["runPlugin"] =>
  (command, args, env) =>
    new Promise<number>((resolve) => {
      const child = NodeChildProcess.spawn(command, [...args], { env: { ...env }, stdio });
      const forward = (signal: NodeJS.Signals) => () => child.kill(signal);
      const handlers = SIGNALS.map((signal) => [signal, forward(signal)] as const);
      for (const [signal, handler] of handlers) process.on(signal, handler);
      const done = (code: number) => {
        for (const [signal, handler] of handlers) process.off(signal, handler);
        resolve(code);
      };
      child.on("error", () => done(EXIT_REFUSED));
      child.on("exit", (code, signal) => done(code ?? (signal === null ? EXIT_REFUSED : 128)));
    });

const REFUSAL_TEXT: Readonly<Record<SsmProxyRefusal, string>> = {
  "bad-request": "Ahrena Code did not accept the request.",
  disabled: "Cloud connections are off in Ahrena Code.",
  "unknown-session": "Ahrena Code has no AWS session by that name.",
  "sign-in-failed": "The AWS sign-in did not finish.",
  "sign-in-timed-out": "The AWS sign-in did not finish in time.",
  denied: "AWS denied access to that machine.",
  "target-offline": "The machine's SSM agent is offline.",
  failed: "Ahrena Code could not open the session.",
};

const decodeRequest = Schema.decodeUnknownOption(SsmProxyRequest);

const parseArguments = (argv: ReadonlyArray<string>) => {
  const [targetId, port, sessionId, region] = argv;
  if (argv.length !== 4) return Option.none();
  return decodeRequest({ v: 1, sessionId, region, targetId, port: Number(port) });
};

/**
 * `ssm-proxy <instance-id> <port> <session> <region>`: what `ProxyCommand` runs. The running app
 * opens the session with its own credentials and answers over the private socket with the session
 * reply alone. This process never receives AWS credentials: it hands that reply to the bundled
 * plugin, which carries the ssh bytes on stdin and stdout.
 */
export async function runSsmProxy(
  argv: ReadonlyArray<string>,
  deps: SsmProxyDeps,
): Promise<number> {
  const request = parseArguments(argv);
  if (Option.isNone(request)) {
    deps.stderr("usage: ssm-proxy <instance-id> <port> <session> <region>\n");
    return EXIT_USAGE;
  }
  const verdict = verifyDirectory(NodePath.dirname(deps.socketPath), deps.uid);
  if (verdict === "missing") {
    deps.stderr("Ahrena Code is not running. Open it and try again.\n");
    return EXIT_NOT_RUNNING;
  }
  if (verdict !== "ok") {
    deps.stderr("The Ahrena Code socket directory is not private; not connecting.\n");
    return EXIT_UNSAFE_DIRECTORY;
  }
  const answer = await deps.ask(deps.socketPath, encodeRequestLine(request.value));
  if (answer.kind === "unreachable") {
    deps.stderr("Ahrena Code is not running. Open it and try again.\n");
    return EXIT_NOT_RUNNING;
  }
  const response = decodeResponseLine(answer.line);
  if (response === null) {
    deps.stderr(`${REFUSAL_TEXT.failed}\n`);
    return EXIT_REFUSED;
  }
  if (!response.ok) {
    deps.stderr(`${REFUSAL_TEXT[response.reason]}\n`);
    return EXIT_REFUSED;
  }
  const args = pluginArguments({
    region: request.value.region,
    targetId: request.value.targetId,
    documentName: "AWS-StartSSHSession",
    parameters: { portNumber: [String(request.value.port)] },
  });
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(deps.baseEnv))
    if (value !== undefined) env[name] = value;
  // The plugin gets the session reply and no credential; it must not look for one on this machine.
  return deps.runPlugin(deps.pluginPath, args, {
    ...env,
    ...startSessionEnvironment(response.session),
    SSM_PLUGIN_SKIP_CLIENT_CONFIGURE: "true",
  });
}
