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
    expect(dev?.profiles).toEqual([
      { name: "dev-admin", region: "eu-west-1", accountId: "111111111111", roleName: "Admin" },
    ]);
    expect(JSON.stringify(parsed.config)).not.toMatch(/AKIAFAKE/);
    expect(unsafe).toMatchObject({ name: "--debug", loginSupported: false });
    expect(old).toMatchObject({ name: "old", kind: "legacy", startUrlHost: "legacy.awsapps.com" });
    expect(parsed.config.outOfScope).toEqual([
      { name: "default", reason: "no-sso" },
      { name: "keys", reason: "no-sso" },
      { name: "dangling", reason: "missing-sso-session" },
    ]);
  });

  it("#565/AC-1 a legacy profile carries its account id and role name", () => {
    const parsed = parseAwsConfig(CONFIG);
    if (!parsed.ok) throw new Error("expected a parse");
    const old = parsed.config.sessions.find((session) => session.name === "old");
    expect(old?.profiles).toEqual([
      { name: "old", region: null, accountId: "222222222222", roleName: "Reader" },
    ]);
  });

  it("#565/AC-2 a profile that references an sso-session carries both keys", () => {
    const parsed = parseAwsConfig(CONFIG);
    if (!parsed.ok) throw new Error("expected a parse");
    const dev = parsed.config.sessions.find((session) => session.name === "dev");
    expect(dev?.profiles[0]).toMatchObject({ accountId: "111111111111", roleName: "Admin" });
  });

  it("#565/AC-3 a profile without one or both keys omits the field, not null or empty", () => {
    const parsed = parseAwsConfig(
      [
        "[sso-session s]",
        "sso_start_url = https://a.awsapps.com/start",
        "[profile none]",
        "sso_session = s",
        "[profile only-account]",
        "sso_session = s",
        "sso_account_id = 333333333333",
        "[profile only-role]",
        "sso_session = s",
        "sso_role_name = Reader",
        "[profile blank]",
        "sso_session = s",
        "sso_account_id =",
        "sso_role_name =",
        "",
      ].join("\n"),
    );
    if (!parsed.ok) throw new Error("expected a parse");
    const profiles = parsed.config.sessions[0]?.profiles ?? [];
    expect(profiles).toEqual([
      { name: "none", region: null },
      { name: "only-account", region: null, accountId: "333333333333" },
      { name: "only-role", region: null, roleName: "Reader" },
      { name: "blank", region: null },
    ]);
    for (const profile of profiles) {
      expect("accountId" in profile && profile.accountId === undefined).toBe(false);
      expect("roleName" in profile && profile.roleName === undefined).toBe(false);
    }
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
