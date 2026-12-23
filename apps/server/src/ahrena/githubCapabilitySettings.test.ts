import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { CLAUDE_AHRENA_MCP_TOOL_NAMES } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import { writeGitHubCapabilities } from "./githubCapabilitySettings.ts";

const decodeSettings = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      theme: Schema.optionalKey(Schema.Unknown),
      capabilities: Schema.Record(Schema.String, Schema.String),
    }),
  ),
);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const makeHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-capabilities-" });
  const directory = path.join(home, ".ahrena");
  const filePath = path.join(directory, "settings.json");
  return {
    filePath,
    seed: (contents: string) =>
      fs.makeDirectory(directory).pipe(Effect.andThen(fs.writeFileString(filePath, contents))),
    read: fs.readFileString(filePath),
    write: writeGitHubCapabilities().pipe(Effect.provideService(HostProcess.HomeDirectory, home)),
  };
});

it.layer(NodeServices.layer)("GitHub capability settings", (it) => {
  it.effect("#616/AC-1 creates the file, naming only tools the server's toolkits register", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* home.write;
      const { capabilities } = yield* decodeSettings(yield* home.read);

      assert.equal(capabilities["pull_request.read"], "mcp__ahrena-code__pull_request_read");
      // ClaudeAdapter.test.ts holds this list equal to what the toolkit folders register.
      for (const tool of Object.values(capabilities)) {
        assert.include(CLAUDE_AHRENA_MCP_TOOL_NAMES, tool);
      }
    }),
  );

  it.effect("#616/AC-2 keeps what the app does not own and repairs what it does", () =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* home.seed(
        yield* encodeJson({
          theme: { private: true },
          capabilities: {
            "pull_request.read": "mcp__ahrena-code__delegate_task",
            "pull_request.merge": "mcp__other__merge",
            "someone.else": "mcp__other__tool",
            "retired.capability": "mcp__ahrena-code__no_longer_served",
          },
        }),
      );
      yield* home.write;
      const settings = yield* decodeSettings(yield* home.read);

      assert.deepEqual(settings.theme, { private: true });
      assert.equal(
        settings.capabilities["pull_request.read"],
        "mcp__ahrena-code__pull_request_read",
      );
      assert.equal(settings.capabilities["pull_request.merge"], "mcp__other__merge");
      assert.equal(settings.capabilities["someone.else"], "mcp__other__tool");
      assert.notProperty(settings.capabilities, "retired.capability");

      // Nothing left to change, so the person's own formatting survives the next start.
      const compact = yield* encodeJson(settings);
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFileString(home.filePath, compact);
      yield* home.write;
      assert.equal(yield* home.read, compact);
    }),
  );

  it.effect.each([
    '{ "capabilities": ',
    "[]",
    "null",
    '{ "capabilities": [] }',
    '{ "capabilities": "none" }',
    '{ "capabilities": null }',
  ])("#616/AC-2 leaves a file it cannot merge untouched: %s", (contents) =>
    Effect.gen(function* () {
      const home = yield* makeHome;
      yield* home.seed(contents);
      yield* home.write;
      assert.equal(yield* home.read, contents);
    }),
  );
});
