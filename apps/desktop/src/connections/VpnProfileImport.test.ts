import { DESKTOP_VPN_MAX_PROFILE_BYTES } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";

import { inspectProfile, profileIdFor, profileNameFromFile } from "./VpnProfileImport.ts";

const BASE = "client\ndev tun\nproto udp\nremote vpn.example.test 1194\n";
const INLINE =
  `${BASE}auth-user-pass\n<ca>\n-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n</ca>\n` +
  "<cert>\nMIIC\n</cert>\n<key>\nMIID\n</key>\n<tls-crypt>\nabcd\n</tls-crypt>\n";
const AWS =
  "client\ndev tun\nproto udp\nremote cvpn-endpoint-0abc.prod.clientvpn.us-east-1.amazonaws.com 443\n" +
  "remote-random-hostname\nauth-user-pass\nauth-federate\nauth-retry interact\nreneg-sec 0\n" +
  "cipher AES-256-GCM\n<ca>\nMIIB\n</ca>\n";

const refusal = (content: string) => {
  const result = inspectProfile(content);
  assert.equal(result._tag, "Refused");
  return result._tag === "Refused" ? result : assert.fail("accepted");
};

describe("inspectProfile remotes", () => {
  const withRemotes = (...lines: string[]) => `client\ndev tun\n${lines.join("\n")}\n`;
  const remotesOf = (content: string) => {
    const result = inspectProfile(content);
    return result._tag === "Accepted" ? result.remotes : assert.fail("refused");
  };

  it("#443/AC-1 lists every server host once, in file order, including connection blocks", () => {
    const content = withRemotes(
      "remote a.example.test 1194",
      "<connection>",
      "remote b.example.test 443 tcp",
      "</connection>",
      "remote a.example.test 443",
      "remote 10.0.0.7",
    );
    assert.deepEqual(remotesOf(content), ["a.example.test", "b.example.test", "10.0.0.7"]);
  });

  it("#443/AC-1 refuses a server host that is not a plain host name or address", () => {
    for (const host of ["bad host", "a.example.test/../x", "a\u202eb.example.test", "[::1]"]) {
      const result = inspectProfile(withRemotes(`remote "${host}" 1194`));
      assert.equal(result._tag, "Refused", host);
    }
  });

  it("#443/AC-1 refuses a profile with more servers than a person can check at a glance", () => {
    const many = Array.from({ length: 11 }, (_, index) => `remote h${index}.example.test 1194`);
    assert.equal(inspectProfile(withRemotes(...many))._tag, "Refused");
  });

  it("#443/AC-1 refuses a profile that names no server host", () => {
    const content = "client\ndev tun\n<connection>\nproto udp\n</connection>\n";
    assert.equal(refusal(content).reason, "no-server");
  });
});

describe("inspectProfile", () => {
  it("#443/AC-1 accepts a profile with inline certificates and keys", () => {
    const result = inspectProfile(INLINE);
    assert.deepEqual(result, {
      _tag: "Accepted",
      federated: false,
      needsCredentials: true,
      remotes: ["vpn.example.test"],
    });
  });

  it("#443/AC-1 accepts a profile with no credentials directive and reports it needs none", () => {
    assert.deepEqual(inspectProfile(BASE), {
      _tag: "Accepted",
      federated: false,
      needsCredentials: false,
      remotes: ["vpn.example.test"],
    });
  });

  it("#443/AC-1 imports an AWS Client VPN profile as it is and marks it federated", () => {
    assert.deepEqual(inspectProfile(AWS), {
      _tag: "Accepted",
      federated: true,
      needsCredentials: false,
      remotes: ["cvpn-endpoint-0abc.prod.clientvpn.us-east-1.amazonaws.com"],
    });
  });

  it("#443/AC-1 accepts a remote inside a connection block and CRLF line endings", () => {
    const block = "client\r\n<connection>\r\nremote a.example.test 1194\r\n</connection>\r\n";
    assert.equal(inspectProfile(block)._tag, "Accepted");
  });

  it("#443/AC-1 ignores comments and treats an inline block body as opaque", () => {
    const content = `# note\n; note\n${BASE}<ca>\nup /tmp/x.sh\n</ca>\n`;
    assert.equal(inspectProfile(content)._tag, "Accepted");
  });

  it("#443/AC-1 refuses a profile with no server", () => {
    assert.deepEqual(refusal("client\ndev tun\n"), {
      _tag: "Refused",
      reason: "no-server",
      subject: null,
    });
  });

  it("#443/AC-1 refuses text that is not a profile", () => {
    for (const content of ["", "   \n\n", "# only a comment\n", "\u0000\u0001binary"]) {
      assert.equal(refusal(content).reason, "not-a-profile");
    }
  });

  it("#443/AC-1 refuses a profile larger than the helper accepts", () => {
    const content = `${BASE}${"verb 3\n".repeat(DESKTOP_VPN_MAX_PROFILE_BYTES)}`;
    assert.equal(refusal(content).reason, "too-large");
  });

  it("#443/AC-1 refuses files outside the profile and names only the directive", () => {
    for (const line of ["ca /tmp/ca.crt", "key /Users/me/secret.key", "tls-auth ta.key 1"]) {
      const result = refusal(`${BASE}${line}\n`);
      assert.equal(result.reason, "external-files");
      assert.equal(result.subject, line.split(" ")[0]);
    }
    assert.equal(refusal(`${BASE}auth-user-pass /tmp/pass.txt\n`).reason, "external-files");
    assert.equal(refusal(`${BASE}http-proxy p 8080 /tmp/auth\n`).reason, "external-files");
  });

  it("#443/AC-1 refuses directives that run commands", () => {
    for (const line of ["up /tmp/x.sh", "plugin /tmp/x.dylib", "route-up x", "script-security 2"]) {
      const result = refusal(`${BASE}${line}\n`);
      assert.equal(result.reason, "runs-commands");
      assert.equal(result.subject, line.split(" ")[0]);
    }
    assert.equal(inspectProfile(`${BASE}script-security 1\n`)._tag, "Accepted");
  });

  it("#443/AC-1 reports an unsupported directive before saving, never its arguments", () => {
    const result = refusal(`${BASE}made-up-option secret-argument\n`);
    assert.deepEqual(result, {
      _tag: "Refused",
      reason: "unsupported-directive",
      subject: "made-up-option",
    });
    assert.equal(refusal(`${BASE}mode server\n`).reason, "unsupported-directive");
    assert.equal(refusal(`${BASE}<surprise>\nx\n</surprise>\n`).reason, "unsupported-directive");
  });

  it("#443/AC-1 hides a directive name that is not plain", () => {
    assert.equal(refusal(`${BASE}Bad_Name x\n`).subject, null);
  });

  it("#443/AC-1 refuses an unclosed inline block or a quote that never closes", () => {
    assert.equal(refusal(`${BASE}<ca>\nMIIB\n`).reason, "not-a-profile");
    assert.equal(refusal(`${BASE}remote "oops 1194\n`).reason, "not-a-profile");
  });
});

describe("profile names", () => {
  it("#443/AC-1 takes the name from the file name without folders or the extension", () => {
    assert.equal(profileNameFromFile("work.ovpn"), "work");
    assert.equal(profileNameFromFile("/Users/me/Downloads/Work VPN.OVPN"), "Work VPN");
    assert.equal(profileNameFromFile("C:\\vpn\\office.ovpn"), "office");
    assert.equal(profileNameFromFile(".ovpn"), null);
    assert.equal(profileNameFromFile("  "), null);
    assert.equal(profileNameFromFile(`${"a".repeat(300)}.ovpn`)?.length, 256);
  });

  it("#443/AC-1 derives a stable id that matches the contract and avoids a taken one", () => {
    assert.equal(profileIdFor("Work VPN", new Set()), "Work-VPN");
    assert.equal(profileIdFor("Work VPN", new Set(["Work-VPN"])), "Work-VPN-2");
    assert.equal(profileIdFor("!!!", new Set()), "profile");
    assert.equal(profileIdFor("é", new Set()), "profile");
    assert.match(profileIdFor("a".repeat(200), new Set()), /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
  });
});
