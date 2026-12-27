// oxlint-disable effecttsgo/node-builtin-import -- the proxy talks to a fake app over a real Unix socket and runs a real fake plugin
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";

import { afterEach, assert, beforeEach, describe, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import { makeExecutableTempDir } from "@t3tools/shared/testing/executableTempDir";

import { encodeResponseLine, type SsmProxyResponse } from "./SsmProxyProtocol.ts";
import { askAgent, makePluginRunner, runSsmProxy } from "./SsmProxyClient.ts";

const TOKEN = "stream-token-1a2b3c";
const TARGET = "i-0123456789abcdef0";
const uid = process.getuid?.() ?? 0;

const FAKE_PLUGIN = `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({
  argv: process.argv.slice(2),
  path: process.env.PATH ?? null,
  awsVariables: Object.keys(process.env).filter((name) => name.startsWith("AWS_")),
  response: process.env.AWS_SSM_START_SESSION_RESPONSE ?? null,
  skipConfigure: process.env.SSM_PLUGIN_SKIP_CLIENT_CONFIGURE ?? null,
}));
process.exit(Number(process.env.FAKE_EXIT ?? 0));
`;
const Seen = Schema.Struct({
  argv: Schema.Array(Schema.String),
  path: Schema.NullOr(Schema.String),
  awsVariables: Schema.Array(Schema.String),
  response: Schema.NullOr(Schema.String),
  skipConfigure: Schema.NullOr(Schema.String),
});
const decodeSeen = Schema.decodeUnknownSync(Seen);

const grant: SsmProxyResponse = {
  ok: true,
  session: { SessionId: "s-1", TokenValue: TOKEN, StreamUrl: "wss://ssmmessages.example/x" },
};

interface Harness {
  readonly agentDir: string;
  readonly socketPath: string;
  readonly plugin: string;
  readonly record: string;
  readonly requests: string[];
  reply: (line: string) => Promise<string>;
  server: NodeNet.Server | null;
  readonly root: string;
}
let h: Harness;

const listen = (): Promise<void> =>
  new Promise((resolve) => {
    h.server = NodeNet.createServer((socket) => {
      let buffer = "";
      socket.on("data", (chunk) => {
        buffer += chunk.toString("utf8");
        if (!buffer.includes("\n")) return;
        h.requests.push(buffer);
        void h.reply(buffer).then((out) => socket.end(out));
      });
    });
    h.server.listen(h.socketPath, resolve);
  });

beforeEach(() => {
  const root = makeExecutableTempDir("ssm-px-");
  const agentDir = NodePath.join(root, "run");
  NodeFS.mkdirSync(agentDir, { mode: 0o700 });
  const plugin = NodePath.join(root, "session-manager-plugin");
  NodeFS.writeFileSync(plugin, FAKE_PLUGIN, { mode: 0o755 });
  h = {
    root,
    agentDir,
    socketPath: NodePath.join(agentDir, "ssm-proxy.sock"),
    plugin,
    record: NodePath.join(root, "record.json"),
    requests: [],
    reply: () => Promise.resolve(encodeResponseLine(grant)),
    server: null,
  };
});
afterEach(() => {
  h.server?.close();
  NodeFS.rmSync(h.root, { recursive: true, force: true });
});

const run = async (argv: ReadonlyArray<string>, extraEnv: Record<string, string> = {}) => {
  const stderr: string[] = [];
  const code = await runSsmProxy(argv, {
    uid,
    socketPath: h.socketPath,
    pluginPath: h.plugin,
    baseEnv: { PATH: "", FAKE_RECORD: h.record, ...extraEnv },
    ask: askAgent,
    runPlugin: makePluginRunner("ignore"),
    stderr: (text) => stderr.push(text),
  });
  return { code, stderr: stderr.join("") };
};
const args = [TARGET, "22", "work", "us-east-1"];

describe("#444/AC-7 the ssm-proxy command against a fake app", () => {
  it("#444/AC-7 asks the app for the session and runs the bundled plugin with the grant in its environment", async () => {
    await listen();
    const { code } = await run(args);
    assert.equal(code, 0);
    assert.equal(h.requests.length, 1);
    const seen = decodeSeen(JSON.parse(NodeFS.readFileSync(h.record, "utf8")));
    assert.equal(seen.path, "");
    assert.deepEqual(seen.awsVariables, ["AWS_SSM_START_SESSION_RESPONSE"]);
    assert.equal(seen.skipConfigure, "true");
    assert.deepEqual(JSON.parse(seen.response ?? ""), {
      SessionId: "s-1",
      TokenValue: TOKEN,
      StreamUrl: "wss://ssmmessages.example/x",
    });
    const [response, region, verb, , params, endpoint] = seen.argv;
    assert.equal(region, "us-east-1");
    assert.equal(verb, "StartSession");
    assert.equal(endpoint, "https://ssm.us-east-1.amazonaws.com");
    assert.equal(response, "AWS_SSM_START_SESSION_RESPONSE");
    assert.deepEqual(JSON.parse(params ?? ""), {
      Target: TARGET,
      DocumentName: "AWS-StartSSHSession",
      Parameters: { portNumber: ["22"] },
    });
    assert.notInclude(JSON.stringify(seen.argv), TOKEN);
    assert.notInclude(JSON.stringify(seen.argv), "ssmmessages");
  });

  it("#444/AC-7 waits for the app to sign in again when the session has expired", async () => {
    let release: () => void = () => undefined;
    const signedIn = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrive: () => void = () => undefined;
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    h.reply = () => {
      arrive();
      return signedIn.then(() => encodeResponseLine(grant));
    };
    await listen();
    let finished = false;
    const running = run(args).then((result) => {
      finished = true;
      return result;
    });
    await arrived;
    assert.isFalse(finished);
    assert.isFalse(NodeFS.existsSync(h.record));
    release();
    assert.equal((await running).code, 0);
    assert.isTrue(NodeFS.existsSync(h.record));
  });

  it("#444/AC-7 runs nothing when the sign-in does not finish, and says why without a secret", async () => {
    h.reply = () => Promise.resolve(encodeResponseLine({ ok: false, reason: "sign-in-timed-out" }));
    await listen();
    const { code, stderr } = await run(args);
    assert.equal(code, 1);
    assert.include(stderr, "sign-in");
    assert.isFalse(NodeFS.existsSync(h.record));
  });

  it("#444/AC-7 runs nothing for a reply that is not the schema", async () => {
    h.reply = () => Promise.resolve(`${JSON.stringify({ ok: true, session: {} })}\n`);
    await listen();
    const { code } = await run(args);
    assert.equal(code, 1);
    assert.isFalse(NodeFS.existsSync(h.record));
  });

  it("#444/AC-7 reports that the app is not running when nothing listens", async () => {
    const { code, stderr } = await run(args);
    assert.equal(code, 2);
    assert.include(stderr, "not running");
  });

  it("#444/AC-7 never connects to a directory other users can enter", async () => {
    await listen();
    NodeFS.chmodSync(h.agentDir, 0o755);
    const { code, stderr } = await run(args);
    assert.equal(code, 3);
    assert.include(stderr, "not private");
    assert.equal(h.requests.length, 0);
  });

  it("#444/AC-7 refuses arguments that are not a target, a port, a session and a region", async () => {
    await listen();
    for (const bad of [
      [],
      ["db.internal", "22", "work", "us-east-1"],
      [TARGET, "99999", "work", "us-east-1"],
      [TARGET, "22", "work", "x/../y"],
    ]) {
      assert.equal((await run(bad)).code, 64);
    }
    assert.equal(h.requests.length, 0);
  });

  it("#444/AC-7 leaves no file with a credential beside the socket and passes on the plugin's exit code", async () => {
    await listen();
    const { code } = await run(args, { FAKE_EXIT: "7" });
    assert.equal(code, 7);
    assert.deepEqual(NodeFS.readdirSync(h.agentDir), ["ssm-proxy.sock"]);
  });
});
