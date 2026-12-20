import { assert, describe, it } from "@effect/vitest";

import type { SsmProxyDeps } from "./SsmProxyClient.ts";
import { runFromLauncher } from "./SsmProxyEntry.ts";

const base = {
  uid: 501,
  argv: ["i-0123456789abcdef0", "22", "acme", "sa-east-1"],
  variables: {
    AHRENA_SSM_SOCKET: "/Users/dev/.ahrena-code/run/ssm-proxy.sock",
    AHRENA_SSM_PLUGIN: "/App/ssm/session-manager-plugin",
  },
} as const;

const plumbing = (messages: string[]): Pick<SsmProxyDeps, "ask" | "runPlugin" | "stderr"> => ({
  ask: () => Promise.resolve({ kind: "unreachable" }),
  runPlugin: () => Promise.resolve(0),
  stderr: (text) => void messages.push(text),
});

describe("#444/AC-7 the entry the launcher runs", () => {
  it("#444/AC-7 refuses to run when the launcher did not set the socket and the plugin", async () => {
    const messages: string[] = [];
    const code = await runFromLauncher({ ...base, variables: {} }, plumbing(messages));
    assert.equal(code, 64);
    assert.deepEqual(messages, ["ssm-proxy must be started by the Ahrena Code launcher.\n"]);
  });

  it("#444/AC-7 refuses to run where the system has no user id", async () => {
    const code = await runFromLauncher({ ...base, uid: undefined }, plumbing([]));
    assert.equal(code, 64);
  });

  it("#444/AC-7 hands the socket, the plugin and the arguments to the proxy", async () => {
    const messages: string[] = [];
    const code = await runFromLauncher(base, plumbing(messages));
    assert.equal(code, 2);
    assert.deepEqual(messages, ["Ahrena Code is not running. Open it and try again.\n"]);
  });
});
