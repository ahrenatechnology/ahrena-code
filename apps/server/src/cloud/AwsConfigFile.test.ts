import { describe, expect, it } from "vite-plus/test";

import { awsConfigPath, parseAwsConfig } from "./AwsConfigFile.ts";

const CONFIG = `
[default]
region = us-east-2

[sso-session dev]
sso_start_url = https://example-portal.awsapps.com/start
sso_region = us-east-2
sso_registration_scopes = sso:account:access

[sso-session --debug]
sso_start_url = https://example-portal.awsapps.com/start
sso_region = us-east-2

[profile dev-admin]
sso_session = dev
sso_account_id = 111111111111
sso_role_name = Admin
region = eu-west-1

[profile old]
sso_start_url = https://legacy.awsapps.com/start#/
sso_region = us-east-1
sso_account_id = 222222222222
sso_role_name = Reader

[profile keys]
aws_access_key_id = AKIAFAKEFAKEFAKEFAKE

[profile dangling]
sso_session = nowhere
`;

describe("parseAwsConfig", () => {
  it("groups profiles under their sessions and keeps only the start URL's host", () => {
    const parsed = parseAwsConfig(CONFIG);
    if (!parsed.ok) throw new Error("expected a parse");
    const [dev, unsafe, old] = parsed.config.sessions;
    expect(dev).toMatchObject({
      name: "dev",
      kind: "sso-session",
      startUrlHost: "example-portal.awsapps.com",
      region: "us-east-2",
      loginSupported: true,
    });
    expect(dev?.profiles).toEqual([{ name: "dev-admin", region: "eu-west-1" }]);
    expect(JSON.stringify(parsed.config)).not.toMatch(/111111111111|222222222222|Admin|Reader/);
    expect(unsafe).toMatchObject({ name: "--debug", loginSupported: false });
    expect(old).toMatchObject({ name: "old", kind: "legacy", startUrlHost: "legacy.awsapps.com" });
    expect(parsed.config.outOfScope).toEqual([
      { name: "default", reason: "no-sso" },
      { name: "keys", reason: "no-sso" },
      { name: "dangling", reason: "missing-sso-session" },
    ]);
  });

  it("does not support a legacy profile named like an sso-session", () => {
    const parsed = parseAwsConfig(
      "[sso-session x]\nsso_start_url = https://a.awsapps.com/start\n[profile x]\nsso_start_url = https://b.awsapps.com/start\n",
    );
    if (!parsed.ok) throw new Error("expected a parse");
    expect(parsed.config.sessions.map((s) => [s.kind, s.loginSupported])).toEqual([
      ["sso-session", true],
      ["legacy", false],
    ]);
  });

  it("reports the line of a line that is nothing the CLI reads and nothing of the file", () => {
    expect(parseAwsConfig("[profile a]\nregion us-east-1\n")).toEqual({
      ok: false,
      line: 2,
      reason: "expected-key-value",
    });
    expect(parseAwsConfig("region = us-east-1\n")).toMatchObject({ ok: false, line: 1 });
  });

  it("follows AWS_CONFIG_FILE, then the home folder", () => {
    expect(awsConfigPath({ AWS_CONFIG_FILE: "~/custom" }, "/home/u")).toBe("/home/u/custom");
    expect(awsConfigPath({ AWS_CONFIG_FILE: "/etc/aws" }, "/home/u")).toBe("/etc/aws");
    expect(awsConfigPath({}, "/home/u")).toBe("/home/u/.aws/config");
  });
});
