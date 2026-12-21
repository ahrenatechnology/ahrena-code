import { assert, describe, it } from "@effect/vitest";

import { awsConfigPath, parseAwsConfig } from "./AwsConfig.ts";

const BARTE = [
  "[default]",
  "region = us-east-1",
  "",
  "[sso-session barte]",
  "sso_start_url = https://barte.awsapps.com/start",
  "sso_region = us-east-2",
  "sso_registration_scopes = sso:account:access",
  "",
  "[profile barte-prod]",
  "sso_session = barte",
  "sso_account_id = 111111111111",
  "sso_role_name = Admin",
  "region = us-east-1",
  "",
  "[profile barte-dev]",
  "sso_session = barte",
  "sso_account_id = 222222222222",
  "sso_role_name = ReadOnly",
  "region = us-east-1",
].join("\n");

describe("AwsConfig", () => {
  it("#518/AC-1 reads an sso-session whose region differs from its profiles' region", () => {
    const { sessions } = parseAwsConfig(BARTE);
    assert.lengthOf(sessions, 1);
    assert.strictEqual(sessions[0]?.name, "barte");
    assert.strictEqual(sessions[0]?.kind, "sso-session");
    assert.strictEqual(sessions[0]?.region, "us-east-2");
    assert.deepStrictEqual(
      sessions[0]?.profiles.map((profile) => [profile.name, profile.region]),
      [
        ["barte-prod", "us-east-1"],
        ["barte-dev", "us-east-1"],
      ],
    );
  });

  it("#518/AC-1 lists a legacy SSO profile as a session of its own and the rest as out of scope", () => {
    const text = [
      "[profile old]",
      "sso_start_url = https://old.awsapps.com/start",
      "sso_region = eu-west-1",
      "sso_account_id = 333333333333",
      "sso_role_name = Ops",
      "[profile keys]",
      "aws_access_key_id = AKIAEXAMPLE",
      "[profile dangling]",
      "sso_session = gone",
      "[profile bad name;rm]",
      "sso_session = gone",
    ].join("\n");
    const config = parseAwsConfig(text);
    assert.deepStrictEqual(
      config.sessions.map((session) => [session.name, session.kind]),
      [["old", "legacy"]],
    );
    assert.deepStrictEqual(config.outOfScope, ["keys", "dangling", "bad name;rm"]);
  });

  it("#518/AC-3 keeps a name that is not safe for the command line out of the sessions", () => {
    const text = [
      "[sso-session -oops]",
      "sso_start_url = https://x.awsapps.com/start",
      "sso_region = us-east-1",
      "[sso-session fine]",
      "sso_start_url = https://x.awsapps.com/start",
      "sso_region = us-east-1",
      "[profile $(id)]",
      "sso_session = fine",
      "sso_account_id = 111111111111",
      "sso_role_name = Admin",
    ].join("\n");
    const config = parseAwsConfig(text);
    assert.deepStrictEqual(
      config.sessions.map((session) => [session.name, session.profiles.length]),
      [["fine", 0]],
    );
    assert.deepStrictEqual(config.outOfScope, ["-oops", "$(id)"]);
  });

  it("#518/AC-1 honours AWS_CONFIG_FILE and falls back to ~/.aws/config", () => {
    assert.strictEqual(
      awsConfigPath({ AWS_CONFIG_FILE: "/etc/aws.cfg" }, "/home/ada"),
      "/etc/aws.cfg",
    );
    assert.strictEqual(awsConfigPath({ AWS_CONFIG_FILE: "~/cfg" }, "/home/ada"), "/home/ada/cfg");
    assert.strictEqual(awsConfigPath({}, "/home/ada"), "/home/ada/.aws/config");
  });
});
