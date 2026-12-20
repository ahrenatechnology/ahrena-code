import { assert, describe, it } from "@effect/vitest";
import type { DesktopSsmConnectionConfig } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";

import { buildTunnel, sessionRequest, type TunnelSpecInput } from "./SsmTunnelSpec.ts";

const TOKEN = "token-value-of-the-ssm-session-0a1b2c";
const session = {
  sessionId: "dev-0abc",
  tokenValue: Redacted.make(TOKEN),
  streamUrl: "wss://ssmmessages.sa-east-1.amazonaws.com/v1/data-channel/dev-0abc",
};
const sshConfig: DesktopSsmConnectionConfig = {
  kind: "ssh-over-ssm",
  id: "workstation",
  label: "Workstation",
  sessionId: "acme",
  region: "sa-east-1",
  targetId: "i-0123456789abcdef0",
  sshUser: "dev",
  forwards: [
    { localPort: 14720, remotePort: 4720 },
    { localPort: 13000, remotePort: 3000 },
  ],
};
const forwardConfig: DesktopSsmConnectionConfig = {
  kind: "port-forward",
  id: "api",
  label: "API",
  sessionId: "acme",
  region: "sa-east-1",
  targetId: "i-0123456789abcdef0",
  remotePort: 8080,
};
const input = (config: DesktopSsmConnectionConfig, localPort: number | null): TunnelSpecInput => ({
  config,
  localPort,
  session,
  proxyPath: "/Users/dev/.ahrena-code/bin/ahrena-ssm-proxy",
  pluginPath: "/Applications/Ahrena Code.app/Contents/Resources/ssm/session-manager-plugin",
  sshPath: "/usr/bin/ssh",
  knownHostsPath: "/state/ssm_known_hosts",
});

describe("#444/AC-6 the StartSession request of each kind", () => {
  it("#444/AC-6 a port-forward asks for AWS-StartPortForwardingSession with both ports", () => {
    assert.deepEqual(sessionRequest(forwardConfig, 51234), {
      documentName: "AWS-StartPortForwardingSession",
      parameters: { portNumber: ["8080"], localPortNumber: ["51234"] },
    });
  });

  it("#444/AC-6 an ssh-over-ssm asks for AWS-StartSSHSession on port 22", () => {
    assert.deepEqual(sessionRequest(sshConfig, null), {
      documentName: "AWS-StartSSHSession",
      parameters: { portNumber: ["22"] },
    });
  });
});

describe("#444/AC-2 what the tunnel command carries", () => {
  it("#444/AC-2 a port-forward runs the bundled plugin by its absolute path with the SSM session", () => {
    const spec = buildTunnel(input(forwardConfig, 51234));
    assert.equal(spec.command, input(forwardConfig, 51234).pluginPath);
    assert.deepEqual(spec.localPorts, [51234]);
    const [response, region, verb, profile, parameters, endpoint] = spec.args;
    assert.equal(response, "AWS_SSM_START_SESSION_RESPONSE");
    assert.notInclude(JSON.stringify(spec.args), TOKEN);
    const env = spec.env["AWS_SSM_START_SESSION_RESPONSE"];
    assert.isTrue(typeof env === "object" && Redacted.isRedacted(env));
    assert.deepEqual(JSON.parse(typeof env === "object" ? Redacted.value(env) : ""), {
      SessionId: "dev-0abc",
      TokenValue: TOKEN,
      StreamUrl: session.streamUrl,
    });
    assert.notInclude(JSON.stringify(spec.args), TOKEN);
    assert.notInclude(JSON.stringify(spec.args), session.streamUrl);
    assert.notInclude(JSON.stringify(spec), TOKEN);
    assert.equal(region, "sa-east-1");
    assert.equal(verb, "StartSession");
    assert.equal(profile, "");
    assert.deepEqual(JSON.parse(parameters ?? ""), {
      Target: "i-0123456789abcdef0",
      DocumentName: "AWS-StartPortForwardingSession",
      Parameters: { portNumber: ["8080"], localPortNumber: ["51234"] },
    });
    assert.equal(endpoint, "https://ssm.sa-east-1.amazonaws.com");
  });

  it("#444/AC-6 an ssh-over-ssm runs ssh by its absolute path, one -L per forward, as the given user", () => {
    const spec = buildTunnel(input(sshConfig, null));
    assert.equal(spec.command, "/usr/bin/ssh");
    assert.deepEqual(spec.localPorts, [14720, 13000]);
    const forwards = spec.args.flatMap((arg, i) => (spec.args[i - 1] === "-L" ? [arg] : []));
    assert.deepEqual(forwards, [
      "127.0.0.1:14720:localhost:4720",
      "127.0.0.1:13000:localhost:3000",
    ]);
    assert.deepEqual(spec.args.slice(-3), ["-l", "dev", "i-0123456789abcdef0"]);
    assert.include(spec.args, "ExitOnForwardFailure=yes");
    assert.include(spec.args, "BatchMode=yes");
    assert.include(spec.args, "UserKnownHostsFile=/state/ssm_known_hosts");
    assert.notInclude(spec.args, "-i");
  });

  it("#444/AC-2 ssh runs the ssm-proxy command and holds no credential and no session", () => {
    const spec = buildTunnel(input(sshConfig, null));
    const proxy = spec.args.find((arg) => arg.startsWith("ProxyCommand=")) ?? "";
    assert.equal(
      proxy,
      "ProxyCommand='/Users/dev/.ahrena-code/bin/ahrena-ssm-proxy' '%h' '%p' acme sa-east-1",
    );
    assert.deepEqual(spec.env, {});
    assert.equal(spec.inheritEnv, "without-aws");
    assert.notInclude(JSON.stringify(spec), TOKEN);
    assert.notInclude(JSON.stringify(spec), "AHRENA_SSM");
  });

  it("#444/AC-2 the plugin of a port-forward keeps the AWS variables it is given", () => {
    assert.equal(buildTunnel(input(forwardConfig, 51234)).inheritEnv, "all");
  });

  it("#444/AC-6 an identity file adds -i and IdentitiesOnly", () => {
    const spec = buildTunnel(
      input({ ...sshConfig, kind: "ssh-over-ssm", identityFile: "/Users/dev/.ssh/id_work" }, null),
    );
    const at = spec.args.indexOf("-i");
    assert.equal(spec.args[at + 1], "/Users/dev/.ssh/id_work");
    assert.include(spec.args, "IdentitiesOnly=yes");
  });
});
