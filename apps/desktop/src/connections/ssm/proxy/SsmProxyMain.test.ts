// oxlint-disable effecttsgo/node-builtin-import -- the entry is run as a real child process, as ssh runs it through the launcher
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";

import { assert, describe, it } from "@effect/vitest";

const entry = NodeURL.fileURLToPath(new URL("./SsmProxyMain.ts", import.meta.url));

describe("#444/AC-7 the composition root ssh runs", () => {
  it("#444/AC-7 exits 64 and names the launcher when it was not started by the launcher", () => {
    const { AHRENA_SSM_SOCKET: _socket, AHRENA_SSM_PLUGIN: _plugin, ...variables } = process.env;
    const result = NodeChildProcess.spawnSync(
      process.execPath,
      [entry, "i-0123456789abcdef0", "22", "acme", "sa-east-1"],
      { env: variables, encoding: "utf8", timeout: 20_000 },
    );
    assert.equal(result.status, 64);
    assert.equal(result.stderr, "ssm-proxy must be started by the Ahrena Code launcher.\n");
  });
});
