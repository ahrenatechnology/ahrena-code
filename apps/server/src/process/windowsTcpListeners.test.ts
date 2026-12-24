import { expect, it, vi } from "vite-plus/test";
import { readWindowsChildSockets, type TcpQuery } from "./windowsTcpListeners.ts";

const loopback = 0x7f000001;
const listener = { pid: 42, state: 2, local: loopback, port: 4300, remote: 0, peer: 0 };
const accepted = { ...listener, state: 5, remote: loopback, peer: 50000 };
function table(...rows: Array<typeof listener>): TcpQuery {
  return (buffer: Buffer, size: Buffer, family: number, kind: number) => {
    if (family !== 2 || kind !== 5) return 87;
    size.writeUInt32LE(4 + 24 * rows.length);
    buffer.writeUInt32LE(rows.length);
    rows.forEach((row, i) => {
      const offset = 4 + 24 * i;
      buffer.writeUInt32LE(row.state, offset);
      buffer.writeUInt32BE(row.local, offset + 4);
      buffer.writeUInt16BE(row.port, offset + 8);
      buffer.writeUInt32BE(row.remote, offset + 12);
      buffer.writeUInt16BE(row.peer, offset + 16);
      buffer.writeUInt32LE(row.pid, offset + 20);
    });
    return 0;
  };
}
it("reads IPv4 OWNER_PID_ALL with network-order ports after bounded resize", () => {
  const query = vi.fn(table(listener, accepted)).mockImplementationOnce((_, size) => {
    size.writeUInt32LE(8192);
    return 122;
  });
  expect(readWindowsChildSockets(query, 42)).toEqual([
    { port: 4300, peer: 0 },
    { port: 4300, peer: 50000 },
  ]);
  expect(query).toHaveBeenCalledTimes(2);
});
it.each([
  { ...accepted, pid: 43 },
  { ...accepted, local: 0 },
  { ...accepted, remote: 0x7f000002 },
  { ...accepted, state: 4 },
  { ...accepted, peer: 0 },
  { ...accepted, port: 50000, peer: 4300 },
])("excludes a nonmatching owner or endpoint %#", (row) => {
  expect(readWindowsChildSockets(table(listener, row), 42)).toEqual([{ port: 4300, peer: 0 }]);
});
it("rejects ambiguous listeners and conflicting or duplicate established rows", () => {
  for (const extra of [
    listener,
    { ...listener, port: 4301 },
    { ...listener, pid: 43 },
    { ...listener, local: 0, pid: 43 },
    accepted,
    { ...accepted, pid: 43 },
  ]) {
    expect(readWindowsChildSockets(table(listener, accepted, extra), 42)).toBeNull();
  }
});
it("never uses partial, failed, or oversized native tables", () => {
  expect(readWindowsChildSockets(() => 5, 42)).toBeNull();
  expect(
    readWindowsChildSockets(() => {
      throw new Error("native failure");
    }, 42),
  ).toBeNull();
  expect(
    readWindowsChildSockets((_, size) => {
      size.writeUInt32LE(0xffffffff);
      return 122;
    }, 42),
  ).toBeNull();
  expect(
    readWindowsChildSockets((buffer, size, family, kind) => {
      table(listener, accepted)(buffer, size, family, kind);
      size.writeUInt32LE(51);
      return 0;
    }, 42),
  ).toBeNull();
});
