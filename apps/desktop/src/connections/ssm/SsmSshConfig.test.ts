import { assert, describe, it } from "@effect/vitest";

import { parseSshConfig } from "./SsmSshConfig.ts";

const request = { sessionId: "acme", region: "sa-east-1", home: "/Users/dev" } as const;
const INSTANCE = "i-0123456789abcdef0";

describe("#444/AC-8 the read-only ~/.ssh/config import", () => {
  it("#444/AC-8 turns a Host with an instance id, a user and forwards into a ready config", () => {
    const text = [
      "# my boxes",
      "Host workstation",
      `  HostName ${INSTANCE}`,
      "  User ubuntu",
      "  IdentityFile ~/.ssh/ws_ed25519",
      "  LocalForward 8080 localhost:3000",
      "  LocalForward 127.0.0.1:5432 localhost:5432",
    ].join("\n");
    const parsed = parseSshConfig(text, request);
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(parsed.hosts, [
      {
        alias: "workstation",
        config: {
          id: "workstation",
          label: "workstation",
          sessionId: "acme",
          region: "sa-east-1",
          targetId: INSTANCE,
          kind: "ssh-over-ssm",
          sshUser: "ubuntu",
          identityFile: "/Users/dev/.ssh/ws_ed25519",
          forwards: [
            { localPort: 8080, remotePort: 3000 },
            { localPort: 5432, remotePort: 5432 },
          ],
        },
      },
    ]);
  });

  it("#444/AC-8 reads Keyword=value, any case of keyword and quoted values", () => {
    const parsed = parseSshConfig(`host box\n  hostname=${INSTANCE}\n  USER = "deploy"\n`, request);
    assert.equal(parsed.hosts[0]?.config.kind, "ssh-over-ssm");
    assert.deepEqual(parsed.issues, []);
    assert.equal(
      parsed.hosts[0]?.config.kind === "ssh-over-ssm" ? parsed.hosts[0].config.sshUser : "",
      "deploy",
    );
  });

  it("#444/AC-8 uses the alias as the instance id when there is no HostName", () => {
    const parsed = parseSshConfig(`Host ${INSTANCE}\n  User ubuntu\n`, request);
    assert.equal(parsed.hosts.length, 1);
    assert.equal(parsed.hosts[0]?.config.targetId, INSTANCE);
    assert.equal(parsed.hosts[0]?.config.id, INSTANCE);
  });

  it("#444/AC-8 reports a host with no user, and only counts one that is not an instance", () => {
    const parsed = parseSshConfig(
      [
        "Host plain",
        "  HostName example.com",
        "  User me",
        `Host nouser`,
        `  HostName ${INSTANCE}`,
      ].join("\n"),
      request,
    );
    assert.deepEqual(parsed.hosts, []);
    assert.deepEqual(parsed.issues, [{ alias: "nouser", reason: "no-user" }]);
    assert.equal(parsed.skipped, 1);
  });

  it("#444/AC-8 ignores wildcard and negated patterns, Match blocks and unknown keywords", () => {
    const parsed = parseSshConfig(
      [
        "Host *",
        "  User root",
        "Host !skip dev-?",
        "  User root",
        "Match host foo",
        `  HostName ${INSTANCE}`,
        "Host real",
        `  HostName ${INSTANCE}`,
        "  User ubuntu",
        "  ProxyJump bastion",
        "  ForwardAgent yes",
      ].join("\n"),
      request,
    );
    assert.deepEqual(parsed.issues, []);
    assert.deepEqual(
      parsed.hosts.map((host) => host.alias),
      ["real"],
    );
  });

  it("#444/AC-8 imports every alias of a Host line as its own entry", () => {
    const parsed = parseSshConfig(`Host one two\n  HostName ${INSTANCE}\n  User ubuntu\n`, request);
    assert.deepEqual(
      parsed.hosts.map((host) => host.config.id),
      ["one", "two"],
    );
  });

  it("#444/AC-8 keeps only forwards that go to this machine and reports the others", () => {
    const parsed = parseSshConfig(
      [
        "Host box",
        `  HostName ${INSTANCE}`,
        "  User ubuntu",
        "  LocalForward 8080 localhost:80",
        "  LocalForward 8081 db.internal:5432",
        "  LocalForward 0.0.0.0:8082 localhost:82",
        "  LocalForward nope",
        "  LocalForward 99999 localhost:80",
      ].join("\n"),
      request,
    );
    const config = parsed.hosts[0]?.config;
    assert.deepEqual(config?.kind === "ssh-over-ssm" ? config.forwards : null, [
      { localPort: 8080, remotePort: 80 },
    ]);
    assert.deepEqual(parsed.issues, [
      { alias: "box", reason: "forward-not-local" },
      { alias: "box", reason: "forward-not-local" },
      { alias: "box", reason: "invalid-forward" },
      { alias: "box", reason: "invalid-forward" },
    ]);
  });

  it("#444/AC-8 drops a relative identity file but keeps the host", () => {
    const parsed = parseSshConfig(
      `Host box\n  HostName ${INSTANCE}\n  User ubuntu\n  IdentityFile keys/id\n`,
      request,
    );
    const config = parsed.hosts[0]?.config;
    assert.isTrue(config !== undefined && !("identityFile" in config));
    assert.deepEqual(parsed.issues, [{ alias: "box", reason: "identity-not-absolute" }]);
  });

  it("#444/AC-8 slugifies the alias into a connection id, or reports it", () => {
    const parsed = parseSshConfig(
      [
        "Host My_Box.Prod",
        `  HostName ${INSTANCE}`,
        "  User ubuntu",
        "Host ___",
        `  HostName ${INSTANCE}`,
        "  User ubuntu",
      ].join("\n"),
      request,
    );
    assert.equal(parsed.hosts[0]?.config.id, "my-box-prod");
    assert.equal(parsed.hosts[0]?.alias, "My_Box.Prod");
    assert.deepEqual(parsed.issues, [{ alias: "___", reason: "bad-alias" }]);
  });

  it("#444/AC-8 never echoes the file's text into an issue", () => {
    const parsed = parseSshConfig(
      "Host plain\n  HostName secret-looking-host.example.com\n  User me\n",
      request,
    );
    assert.notInclude(JSON.stringify(parsed), "secret-looking-host");
    assert.notInclude(JSON.stringify(parsed), "plain");
    assert.equal(parsed.skipped, 1);
  });

  it("#444/AC-8 skips an alias longer than 256 characters instead of returning it", () => {
    const long = "a".repeat(257);
    const parsed = parseSshConfig(`Host ${long}\n  HostName ${INSTANCE}\n  User ubuntu\n`, request);
    assert.deepEqual(parsed.hosts, []);
    assert.deepEqual(parsed.issues, []);
    assert.equal(parsed.skipped, 1);
    const fits = parseSshConfig(
      `Host ${"b".repeat(256)}\n  HostName ${INSTANCE}\n  User ubuntu\n`,
      request,
    );
    assert.equal(fits.hosts.length, 1);
  });

  it("#444/AC-8 returns at most 256 hosts and counts each one left out as skipped", () => {
    const text = Array.from(
      { length: 300 },
      (_, index) => `Host box${index}\n  HostName ${INSTANCE}\n  User ubuntu\n`,
    ).join("");
    const parsed = parseSshConfig(text, request);
    assert.equal(parsed.hosts.length, 256);
    assert.equal(parsed.skipped, 44);
  });

  it("#444/AC-8 returns at most 512 issues and counts each one left out as skipped", () => {
    const text = Array.from(
      { length: 600 },
      (_, index) => `Host box${index}\n  HostName ${INSTANCE}\n`,
    ).join("");
    const parsed = parseSshConfig(text, request);
    assert.equal(parsed.hosts.length, 0);
    assert.equal(parsed.issues.length, 512);
    assert.equal(parsed.skipped, 88);
  });
});
