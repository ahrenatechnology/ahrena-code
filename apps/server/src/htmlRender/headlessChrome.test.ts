// An exported page has no route to the internet at all: the browser is handed a proxy that refuses
// every connection and a resolver that finds nothing. A page that names a public host through
// preconnect or dns-prefetch needs no HTTP request to leak it, so the proxy and the resolver are what
// these tests watch, not the requests the page makes.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeNet from "node:net";

import * as HeadlessChrome from "./headlessChrome.ts";

const TEST_BROWSER_ENV = "AHRENA_CODE_TEST_HEADLESS_SHELL";
const LEAK_HOST = "leaked-data-7f3a.attacker.example";

// Every way a page can name a host without a script: connection hints, a subresource, a frame.
const NAMING_PAGE = [
  "<!doctype html><html><head>",
  `<link rel="preconnect" href="https://${LEAK_HOST}">`,
  `<link rel="dns-prefetch" href="//${LEAK_HOST}">`,
  `<link rel="stylesheet" href="https://${LEAK_HOST}/style.css">`,
  `</head><body><p>hi</p><img src="https://${LEAK_HOST}/x.png">`,
  `<iframe src="https://${LEAK_HOST}/frame"></iframe></body></html>`,
].join("");

// What the proxy at `port` sends back when asked, as a browser would, to reach `host`.
const askProxy = (port: number, host: string) =>
  Effect.callback<Buffer>((resume) => {
    const chunks: Array<Buffer> = [];
    const socket = NodeNet.connect({ host: "127.0.0.1", port });
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("connect", () => {
      socket.write(Buffer.from([5, 1, 0]));
      socket.write(
        Buffer.concat([
          Buffer.from([5, 1, 0, 3, host.length]),
          Buffer.from(host, "latin1"),
          Buffer.from([0x01, 0xbb]),
        ]),
      );
    });
    socket.on("close", () => resume(Effect.succeed(Buffer.concat(chunks))));
    socket.on("error", () => socket.destroy());
    return Effect.sync(() => socket.destroy());
  });

describe("exportHtml network lockdown", () => {
  it.live(
    "#501/AC-5 hands the browser a proxy that answers nothing for any name, and a resolver that finds none",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-args-" });
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const argsFile = path.join(directory, "args.txt");
        // A FIFO, so the test reads the arguments once the browser wrote them, without polling.
        yield* spawner.exitCode(ChildProcess.make("mkfifo", [argsFile]));
        // A browser that records how it was started and never answers over the debugging pipe.
        const recorder = path.join(directory, "browser");
        yield* fileSystem.writeFileString(
          recorder,
          `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nexec sleep 600\n`,
        );
        yield* fileSystem.chmod(recorder, 0o755);

        const exporting = yield* Effect.forkChild(
          HeadlessChrome.exportHtml({
            executable: recorder,
            noSandbox: true,
            html: NAMING_PAGE,
            format: "pdf",
            timeout: "4 seconds",
          }).pipe(Effect.flip),
        );
        const args = (yield* fileSystem.readFileString(argsFile)).split("\n");

        const proxyArgument = args.filter((arg) => arg.startsWith("--proxy-server="));
        expect(proxyArgument).toHaveLength(1);
        const port = Number(/:(\d+)$/.exec(proxyArgument[0]!)?.[1]);
        // The public proxy answers a greeting and a request, even to refuse one: it resolves names.
        // The proxy an export gets answers with nothing at all, so no name is looked up or reached.
        for (const host of [LEAK_HOST, "203.0.113.9", "localhost"]) {
          const reply = yield* askProxy(port, host);
          expect(reply.byteLength, host).toBe(0);
        }
        expect(args).toContain("--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1");
        expect(args).toContain("--proxy-bypass-list=<-loopback>");
        yield* Fiber.join(exporting);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("#501/AC-5 still exports a page that names public hosts, to a PDF and a PNG", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      for (const format of ["pdf", "png"] as const) {
        const exported = yield* HeadlessChrome.exportHtml({
          executable,
          noSandbox: true,
          html: NAMING_PAGE,
          format,
        });
        expect(exported.bytes.byteLength).toBeGreaterThan(0);
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
