const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pins, verifyArchive } = require("./prepare-release-memory.cjs");
test("#696 verifies the archive before extraction and the raw executable before signing", () => {
  const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  const pin = { archive: abc, binary: abc };
  const bytes = Buffer.from("abc");
  let extracted = false;
  assert.throws(
    () =>
      verifyArchive(pin, Buffer.from("bad"), () => {
        extracted = true;
      }),
    /archive/,
  );
  assert.equal(extracted, false);
  assert.throws(() => verifyArchive(pin, bytes, () => Buffer.from("bad")), /binary/);
  assert.deepEqual(
    verifyArchive(pin, bytes, () => bytes),
    bytes,
  );
  for (const key of ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-x64"]) {
    assert.match(pins[key].archive, /^[a-f0-9]{64}$/);
    assert.match(pins[key].binary, /^[a-f0-9]{64}$/);
  }
});
test("#696 rejects x64, malformed PE and unpinned Windows ARM64 output", () => {
  const { verifyArm } = require("./prepare-release-memory.cjs");
  const file = Buffer.alloc(512);
  file.write("MZ");
  file.writeUInt32LE(128, 60);
  file.write("PE\0\0", 128);
  file.writeUInt16LE(0xaa64, 132);
  const digest = () => require("node:crypto").createHash("sha256").update(file).digest("hex");
  verifyArm(file, digest());
  assert.throws(() => verifyArm(file, "a".repeat(64)));
  file.writeUInt16LE(0x8664, 132);
  assert.throws(() => verifyArm(file, digest()));
  assert.throws(() => verifyArm(Buffer.alloc(0), digest()));
});

test("#696 source and release downloads share bounded curl retries", () => {
  const { curlArgs } = require("./prepare-release-memory.cjs");
  const args = curlArgs("https://example.invalid");
  for (const [flag, limit] of [
    ["--connect-timeout", 30],
    ["--max-time", 300],
    ["--retry", 3],
    ["--retry-max-time", 600],
  ]) {
    const value = Number(args[args.indexOf(flag) + 1]);
    assert.ok(args.includes(flag) && value > 0 && value <= limit, flag);
  }
});
