import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";

import {
  classifyCodexHolder,
  readCodexThreadHolder,
  UNKNOWN_THREAD_HOLDER,
} from "./CodexThreadHolder.ts";

const THREAD = "01a2a5cd-14f8-7c70-81b1-fd079ca8db0d";
const LOCK = `/home/u/.codex/thread-writer-locks/${THREAD}.lock`;
const OWN = "codex app-server -c thread_unload_delay_secs=0";

// Linux descriptors: pid 4242 holds the lock.
const procFileSystem = FileSystem.makeNoop({
  realPath: (path) => Effect.succeed(path),
  readDirectory: (path) =>
    Effect.succeed(path === "/proc" ? ["self", "4242"] : path === "/proc/4242/fd" ? ["7"] : []),
  readLink: () => Effect.succeed(LOCK),
  stat: () => Effect.succeed({ mtime: Option.none() } as FileSystem.File.Info),
});

const read = (platform: NodeJS.Platform, ownPids: ReadonlyArray<number> = []) =>
  readCodexThreadHolder({
    codexHome: "/home/u/.codex",
    nativeThreadId: THREAD,
    ownPids: new Set(ownPids),
    refusedPid: 900,
    fileSystem: procFileSystem,
    run: (_command, args) =>
      Effect.succeed(args.includes("comm=") ? "codex\n" : "1 2-00:00:05 /usr/bin/codex resume\n"),
  }).pipe(Effect.provideService(HostProcess.Platform, platform));

describe("CodexThreadHolder", () => {
  it.each([
    ["/Applications/ChatGPT.app/Contents/Resources/codex app-server", [], "chatgpt_app"],
    ["/home/u/.vscode-server/extensions/openai.chatgpt-1/bin/codex app-server", [], "ide"],
    ["/usr/local/bin/codex resume", ["-zsh"], "codex_cli"],
    ["node /opt/lib/node_modules/@openai/codex/bin/codex.js exec", [], "codex_cli"],
    ["codex app-server --listen unix:///tmp/codex.sock", [], "codex_cli"],
    [OWN, [], "ahrena_code"],
    [OWN, ["/Applications/Ahrena Code.app/Contents/MacOS/Ahrena Code"], "ahrena_code"],
    [OWN, ["/Applications/T3 Code.app/Contents/MacOS/T3 Code"], "unknown"],
    [OWN, ["node /home/u/Workspace/ahrena/ahrena-code/probe.mjs"], "unknown"],
    ["/usr/bin/vim notes", [], "unknown"],
  ] as const)("#813/AC-4 classifies %s under %j as %s", (command, ancestors, kind) => {
    assert.equal(classifyCodexHolder(command, ancestors), kind);
  });

  it.effect("#813/AC-4 reads the holder from open descriptors and dates it", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* read("linux"), {
        clientKind: "codex_cli",
        pid: 4242,
        processName: "codex",
        // The test clock starts at the epoch, two days and five seconds after the holder.
        since: "1969-12-29T23:59:55.000Z",
      });
      assert.equal((yield* read("linux", [4242])).clientKind, "ahrena_code");
    }),
  );

  it.effect("#813/AC-4 stays unknown where the host cannot say", () =>
    Effect.gen(function* () {
      assert.deepEqual(yield* read("win32"), UNKNOWN_THREAD_HOLDER);
    }),
  );
});
