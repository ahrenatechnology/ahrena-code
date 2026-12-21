import { assert, describe, it } from "@effect/vitest";

import { parseMachinesFile } from "./SsmMachinesFile.ts";

const START = ["/usr/bin/ssh", "-f", "-N", "-o", "ControlPersist=no", "ahrena-tunnel"];
const STOP = ["/usr/bin/ssh", "-O", "exit", "ahrena-tunnel"];

const file = (machines: ReadonlyArray<unknown>) => JSON.stringify({ machines });
const workstation = (extra: Record<string, unknown> = {}) => ({
  id: "workstation",
  label: "Workstation",
  port: 14720,
  connection: {
    start: { command: START, timeoutSeconds: 180 },
    stop: { command: STOP },
    cloudProfile: { connector: "aws", profile: "ahrena-workstation" },
  },
  ...extra,
});

describe("#520/AC-1 machines.json", () => {
  it("#520/AC-1 reads a machine with its start, stop and cloud profile", () => {
    const reading = parseMachinesFile(file([workstation()]));
    assert.deepEqual(reading, {
      status: "ok",
      machines: [
        {
          id: "workstation",
          label: "Workstation",
          port: 14720,
          start: { argv: START, timeoutSeconds: 180 },
          stop: { argv: STOP, timeoutSeconds: null },
          cloudProfile: "ahrena-workstation",
        },
      ],
    });
  });

  it("#520/AC-1 ignores credential, update and checkout", () => {
    const reading = parseMachinesFile(
      file([
        workstation({
          connection: {
            start: { command: START },
            credential: { command: ["/bin/echo", "secret"] },
            update: { command: ["/bin/echo", "update"] },
            checkout: "/srv/core",
          },
        }),
      ]),
    );
    assert.equal(reading.status, "ok");
    if (reading.status !== "ok") return;
    assert.deepEqual(reading.machines[0], {
      id: "workstation",
      label: "Workstation",
      port: 14720,
      start: { argv: START, timeoutSeconds: 180 },
      stop: null,
      cloudProfile: null,
    });
  });

  it("#520/AC-1 an invalid stop or cloud profile drops only that field", () => {
    const reading = parseMachinesFile(
      file([
        workstation({
          connection: {
            start: { command: START },
            stop: { command: [] },
            cloudProfile: { connector: "aws", profile: "bad name; rm -rf" },
          },
        }),
      ]),
    );
    assert.equal(reading.status, "ok");
    if (reading.status !== "ok") return;
    assert.equal(reading.machines[0]?.stop, null);
    assert.equal(reading.machines[0]?.cloudProfile, null);
    assert.deepEqual(reading.machines[0]?.start.argv, START);
  });

  it("#520/AC-1 an invalid start drops the connection and the machine is not listed", () => {
    const reading = parseMachinesFile(
      file([workstation({ connection: { start: { command: [""] }, stop: { command: STOP } } })]),
    );
    assert.deepEqual(reading, { status: "ok", machines: [] });
  });

  it("#520/AC-1 a lone reconnect is read as the start command, and a connection wins over it", () => {
    const lone = parseMachinesFile(
      file([
        {
          id: "lab",
          label: "Lab",
          port: 14721,
          reconnect: { command: ["/opt/connect.sh", "restart"], timeoutSeconds: 60 },
        },
      ]),
    );
    assert.equal(lone.status, "ok");
    if (lone.status !== "ok") return;
    assert.deepEqual(lone.machines[0]?.start, {
      argv: ["/opt/connect.sh", "restart"],
      timeoutSeconds: 60,
    });
    assert.equal(lone.machines[0]?.stop, null);

    const both = parseMachinesFile(
      file([workstation({ reconnect: { command: ["/opt/old.sh"], timeoutSeconds: 30 } })]),
    );
    assert.equal(both.status, "ok");
    if (both.status !== "ok") return;
    assert.deepEqual(both.machines[0]?.start.argv, START);
  });

  it("#520/AC-1 a label the wire contract refuses makes the entry invalid", () => {
    const tab = parseMachinesFile(file([workstation({ label: "my\tbox" })]));
    assert.deepEqual(tab, { status: "invalid", reason: "bad-entry" });
  });

  it("#520/AC-1 applies the limits on label, command and timeout", () => {
    const long = parseMachinesFile(file([workstation({ label: "x".repeat(60) })]));
    assert.equal(long.status === "ok" && long.machines[0]?.label.length, 40);
    const beyondWire = parseMachinesFile(file([workstation({ label: "x".repeat(65) })]));
    assert.deepEqual(beyondWire, { status: "invalid", reason: "bad-entry" });
    const slow = parseMachinesFile(
      file([workstation({ connection: { start: { command: START, timeoutSeconds: 901 } } })]),
    );
    assert.deepEqual(slow, { status: "ok", machines: [] });
    const items = parseMachinesFile(
      file([
        workstation({
          connection: { start: { command: Array.from({ length: 33 }, () => "x") } },
        }),
      ]),
    );
    assert.deepEqual(items, { status: "ok", machines: [] });
    const wide = parseMachinesFile(
      file([workstation({ connection: { start: { command: ["x".repeat(1025)] } } })]),
    );
    assert.deepEqual(wide, { status: "ok", machines: [] });
  });

  it("#520/AC-1 a malformed file lists no machine and names a closed reason, never the text", () => {
    for (const text of [
      "{not json",
      JSON.stringify({ machines: "x" }),
      file([{ id: "Bad_Id", label: "x", port: 1 }]),
      file([{ id: "local", label: "x", port: 1 }]),
      file([workstation(), workstation()]),
      file([{ id: "a", label: "  ", port: 1 }]),
      file([{ id: "a", label: "A", port: 70000 }]),
    ]) {
      const reading = parseMachinesFile(text);
      assert.equal(reading.status, "invalid", text);
      assert.notInclude(JSON.stringify(reading), "Bad_Id");
    }
  });

  it("#520/AC-1 a cloud profile of another connector is dropped", () => {
    const reading = parseMachinesFile(
      file([
        workstation({
          connection: {
            start: { command: START },
            cloudProfile: { connector: "gcp", profile: "p" },
          },
        }),
      ]),
    );
    assert.equal(reading.status === "ok" && reading.machines[0]?.cloudProfile, null);
  });
});
