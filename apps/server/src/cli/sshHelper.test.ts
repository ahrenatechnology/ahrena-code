// oxlint-disable effecttsgo/node-builtin-import -- the probe under test speaks raw node:http, so the test serves a real truncated response.
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import { renderBootServiceUnit } from "../cloud/bootService.ts";
import { keepsRunningServer, probe, serviceOwnerOf } from "./sshHelper.ts";

const runtime = (fields: Record<string, unknown>) =>
  JSON.stringify({ version: 1, pid: 42, port: 3773, ...fields });

it("keeps a same-or-newer server and replaces an older or unidentified one", () => {
  assert.isTrue(keepsRunningServer(runtime({ serverVersion: "0.1.6" }), 42, "0.1.6"));
  assert.isTrue(
    keepsRunningServer(runtime({ serverVersion: "0.1.7-nightly.20261102.4080" }), 42, "0.1.6"),
  );
  assert.isFalse(
    keepsRunningServer(runtime({ serverVersion: "0.1.7-nightly.20261102.4080" }), 42, "0.1.7"),
  );
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "0.1.5" }), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "0.1.6" }), 7, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({}), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer(runtime({ serverVersion: "latest" }), 42, "0.1.6"));
  assert.isFalse(keepsRunningServer("", 42, "0.1.6"));
});

it("treats a response cut off mid-body as not ready", async () => {
  const server = NodeHttp.createServer((_request, response) => {
    response.writeHead(200);
    response.write("partial", () => response.socket?.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as NodeNet.AddressInfo;
    assert.strictEqual(await probe(port, 500), "not-ready");
  } finally {
    server.close();
  }
});

const serviceHome = (activeVersion: string | undefined, servedHome?: string) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-ssh-service-owner-"));
  const home = NodePath.join(root, ".ahrena-code");
  NodeFS.mkdirSync(NodePath.join(home, "runtime"), { recursive: true });
  if (activeVersion !== undefined) {
    NodeFS.writeFileSync(
      NodePath.join(home, "runtime", "service-state.json"),
      JSON.stringify({ protocol: 4, activeVersion }),
    );
  }
  const unitPath = NodePath.join(root, "t3code.service");
  const unitHome = servedHome ?? home;
  NodeFS.writeFileSync(
    unitPath,
    renderBootServiceUnit({
      program: [
        `${unitHome}/runtime/versions/${activeVersion ?? "1.0.0"}/t3`,
        "__service-launcher",
      ],
      baseDir: unitHome,
      logPath: `${unitHome}/logs/boot-service.log`,
      unitPath,
    }),
  );
  return { root, home, serviceUnits: [{ path: unitPath }] };
};

it.each([
  ["an older version", "1.0.0", "update"],
  ["this version", "1.2.3", "current"],
  ["a newer version", "2.0.0", "current"],
] as const)(
  "#939/AC-1 says a boot service serving the home on %s needs an update or not",
  async (_, activeVersion, expected) => {
    const { root, home, serviceUnits } = serviceHome(activeVersion);
    try {
      assert.equal(
        await serviceOwnerOf({ baseDir: home, serviceUnits, version: "1.2.3" }),
        expected,
      );
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  },
);

it("#939/AC-6 finds no boot service for a home without a unit or with another home's unit", async () => {
  const { root, home, serviceUnits } = serviceHome("1.0.0", "/elsewhere/.ahrena-code");
  try {
    assert.isUndefined(await serviceOwnerOf({ baseDir: home, serviceUnits, version: "1.2.3" }));
    assert.isUndefined(
      await serviceOwnerOf({
        baseDir: home,
        serviceUnits: [{ path: NodePath.join(root, "missing.service") }],
        version: "1.2.3",
      }),
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

it("#1052/AC-4 sends an SSH launch to install over an Ahrena service still under the old name", async () => {
  const { root, home, serviceUnits } = serviceHome("1.2.3");
  try {
    assert.isUndefined(await serviceOwnerOf({ baseDir: home, serviceUnits: [], version: "1.2.3" }));
    assert.equal(
      await serviceOwnerOf({
        baseDir: home,
        serviceUnits: [],
        legacyServiceUnits: serviceUnits,
        version: "1.2.3",
      }),
      "update",
    );
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});
