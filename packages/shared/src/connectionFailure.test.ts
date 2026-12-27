import { describe, expect, it } from "vite-plus/test";

import { classifyConnectionFailure, connectionFailureReason } from "./connectionFailure.ts";

describe("connectionFailureReason", () => {
  it.each([
    [
      "An error occurred (TargetNotConnected) when calling the StartSession operation",
      "ssm-agent-offline",
    ],
    ["ssh: Could not resolve hostname i-0123: nodename nor servname provided", "host-unknown"],
    ["dev@i-0123: Permission denied (publickey).", "key-refused"],
    ["bind [127.0.0.1]:14720: Address already in use", "port-busy"],
    ["Error when retrieving token from sso: Token has expired and refresh failed", "sso-expired"],
    ["Error loading SSO Token: Token for acme does not exist", "sso-expired"],
    ["SSO expirado, rode aws sso login", "sso-expired"],
    ["kex_exchange_identification: Connection closed by remote host", "proxy-command-failed"],
  ] as const)("maps %j to %s", (text, reason) => {
    expect(connectionFailureReason(text)).toBe(reason);
  });

  it("names a proxy line a cause only beside ssh's exit 255", () => {
    expect(connectionFailureReason("ProxyCommand ended", 255)).toBe("proxy-command-failed");
    expect(connectionFailureReason("ProxyCommand ended", 1)).toBeNull();
    expect(connectionFailureReason("ProxyCommand ended")).toBeNull();
  });

  it("is null for text with no known cause", () => {
    expect(connectionFailureReason("something else entirely", 255)).toBeNull();
  });
});

describe("classifyConnectionFailure", () => {
  it("#880/AC-1 an expired AWS SSO login in a tool result is aws-login-expired", () => {
    const toolResult = [
      "$ aws s3 ls --profile dev",
      "Error when retrieving token from sso: Token has expired and refresh failed",
    ].join("\n");
    expect(classifyConnectionFailure(toolResult)).toBe("aws-login-expired");
  });

  it("#880/AC-1 a dropped SSM or SSH tunnel in a tool result is tunnel-down", () => {
    expect(
      classifyConnectionFailure("kex_exchange_identification: read: Connection reset by peer"),
    ).toBe("tunnel-down");
    expect(classifyConnectionFailure("An error occurred (TargetNotConnected)")).toBe("tunnel-down");
    expect(classifyConnectionFailure("ssh: proxy dialing failed", 255)).toBe("tunnel-down");
  });

  it("#880/AC-1 an ordinary failure is no connection failure", () => {
    for (const text of [
      "",
      "npm ERR! missing script: build",
      "git@github.com: Permission denied (publickey).",
      "ssh: Could not resolve hostname example: nodename nor servname provided",
      "bind [127.0.0.1]:3000: Address already in use",
    ]) {
      expect(classifyConnectionFailure(text), text).toBeNull();
    }
  });
});
