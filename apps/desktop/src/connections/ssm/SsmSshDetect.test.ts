import { assert, describe, it } from "@effect/vitest";

import { detectSsmHosts } from "./SsmSshDetect.ts";

const KNOWN = new Set(["ahrena-workstation", "acme", "acme-admin"]);
const NODE = "mi-0123456789abcdef0";
const INSTANCE = "i-0123456789abcdef0";

const detect = (text: string) => detectSsmHosts(text, KNOWN);
const block = (lines: ReadonlyArray<string>) => lines.join("\n");

describe("#521/AC-2 detecting SSM hosts in an ssh config", () => {
  it("#521/AC-2 a ProxyCommand that runs aws ssm start-session is an SSM host, with its flags", () => {
    const [host, ...rest] = detect(
      block([
        "Host box",
        `  HostName ${INSTANCE}`,
        "  ProxyCommand aws ssm start-session --target %h --document-name AWS-StartSSHSession --parameters portNumber=%p --profile acme --region us-east-1",
      ]),
    );
    assert.equal(rest.length, 0);
    assert.deepEqual(host, {
      aliases: ["box"],
      target: INSTANCE,
      profile: "acme",
      region: "us-east-1",
      port: null,
    });
  });

  it("#521/AC-2 reads --profile=value and --region=value", () => {
    const [host] = detect(
      block([
        "Host box",
        "  ProxyCommand aws ssm start-session --target %h --profile=acme-admin --region=sa-east-1",
      ]),
    );
    assert.equal(host?.profile, "acme-admin");
    assert.equal(host?.region, "sa-east-1");
  });

  it("#521/AC-2 session-manager-plugin, an ssm-named wrapper and a shell wrapping aws are SSM", () => {
    const hosts = detect(
      block([
        "Host plugin",
        "  ProxyCommand session-manager-plugin %h %p",
        "Host wrapper",
        "  ProxyCommand /usr/local/bin/my-ssm-tunnel %h %p",
        "Host shell",
        '  ProxyCommand sh -c "aws ssm start-session --target %h"',
        "Host plain",
        "  ProxyCommand nc %h %p",
      ]),
    );
    assert.deepEqual(
      hosts.map((host) => host.aliases[0]),
      ["plugin", "wrapper", "shell"],
    );
  });

  it("#521/AC-2 a HostName that is an i- or mi- identifier is SSM without a ProxyCommand", () => {
    const hosts = detect(
      block([
        "Host a",
        `  HostName ${INSTANCE}`,
        "Host b",
        `  HostName ${NODE}`,
        "Host c",
        "  HostName github.com",
      ]),
    );
    assert.deepEqual(
      hosts.map((host) => [host.aliases[0], host.target]),
      [
        ["a", INSTANCE],
        ["b", NODE],
      ],
    );
  });

  it("#521/AC-2 a wrapper's trailing profile and region are read when they are known and region-shaped", () => {
    const [host] = detect(
      block([
        "Host ahrena-workstation ahrena-tunnel",
        `  HostName ${NODE}`,
        "  ProxyCommand ~/.ssh/ahrena-ssm-proxy.sh %h %p ahrena-workstation us-east-1",
      ]),
    );
    assert.deepEqual(host?.aliases, ["ahrena-workstation", "ahrena-tunnel"]);
    assert.equal(host?.profile, "ahrena-workstation");
    assert.equal(host?.region, "us-east-1");
  });

  it("#521/AC-2 an unknown profile, or a last argument that is not a region, leaves the default", () => {
    const [unknown, noRegion] = detect(
      block([
        "Host unknown",
        "  ProxyCommand ~/bin/ssm-proxy.sh %h %p stranger us-east-1",
        "Host no-region",
        "  ProxyCommand ~/bin/ssm-proxy.sh %h %p ahrena-workstation",
      ]),
    );
    assert.equal(unknown?.profile, null);
    assert.equal(unknown?.region, "us-east-1");
    assert.equal(noRegion?.profile, null);
    assert.equal(noRegion?.region, null);
  });

  it("#521/AC-2 takes the first LocalForward as the port and skips patterns and Match blocks", () => {
    const hosts = detect(
      block([
        "Host box",
        `  HostName ${INSTANCE}`,
        "  LocalForward 14720 localhost:4720",
        "Host *",
        "  ProxyCommand session-manager-plugin",
        "Host !skip pattern-*",
        `  HostName ${INSTANCE}`,
        "Match host other",
        `  HostName ${NODE}`,
      ]),
    );
    assert.deepEqual(
      hosts.map((host) => [host.aliases, host.port]),
      [[["box"], 14720]],
    );
  });
});
