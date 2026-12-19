import { assert, it } from "@effect/vitest";
import * as NodePath from "@effect/platform-node/NodePath";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as PlatformError from "effect/PlatformError";

import { parseSsoSessions, readSsoSessions } from "./AwsSsoConfigImport.ts";

const config = [
  "[default]",
  "region = us-east-1",
  "",
  "[profile work]",
  "sso_session = corp",
  "sso_account_id = 111111111111",
  "",
  "# a comment",
  "[sso-session corp]",
  "sso_start_url = https://corp.awsapps.com/start",
  "sso_region = us-east-1",
  "sso_registration_scopes = sso:account:access",
  "",
  "[sso-session plain-http]",
  "sso_start_url = http://insecure.example.com/start",
  "sso_region = us-east-1",
  "",
  "[sso-session bad-region]",
  "sso_start_url = https://other.awsapps.com/start",
  "sso_region = not a region",
  "",
  "[sso-session missing-url]",
  "sso_region = eu-west-1",
  "",
  "[sso-session lab]",
  "sso_region   =   eu-west-1",
  "sso_start_url=https://lab.awsapps.com/start#/",
].join("\r\n");

it("#442/AC-1 reads only well-formed https sso-session sections", () => {
  assert.deepEqual(parseSsoSessions(config), [
    { name: "corp", startUrl: "https://corp.awsapps.com/start", region: "us-east-1" },
    { name: "lab", startUrl: "https://lab.awsapps.com/start#/", region: "eu-west-1" },
  ]);
});

it("keeps at most 32 sessions", () => {
  const many = Array.from(
    { length: 40 },
    (_, index) =>
      `[sso-session s${index}]\nsso_start_url = https://s${index}.awsapps.com/start\nsso_region = us-east-1`,
  ).join("\n");
  assert.lengthOf(parseSsoSessions(many), 32);
});

it.effect("#442/AC-2 reads ~/.aws/config read-only and never touches the sso cache", () => {
  const reads: string[] = [];
  const fileSystem = FileSystem.layerNoop({
    readFileString: (path) => {
      reads.push(path);
      return path === "/home/ada/.aws/config"
        ? Effect.succeed(config)
        : Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "readFileString",
            }),
          );
    },
  });
  return Effect.gen(function* () {
    const found = yield* readSsoSessions("/home/ada");
    assert.deepEqual(
      found.map((session) => session.name),
      ["corp", "lab"],
    );
    assert.deepEqual(reads, ["/home/ada/.aws/config"]);
  }).pipe(Effect.provide(Layer.mergeAll(fileSystem, NodePath.layerPosix)));
});

it.effect("returns nothing when ~/.aws/config does not exist or cannot be read", () =>
  Effect.gen(function* () {
    assert.deepEqual(yield* readSsoSessions("/home/ada"), []);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        FileSystem.layerNoop({
          readFileString: () =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "FileSystem",
                method: "readFileString",
              }),
            ),
        }),
        NodePath.layerPosix,
      ),
    ),
  ),
);
