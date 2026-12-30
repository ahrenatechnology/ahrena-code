// oxlint-disable effecttsgo/node-builtin-import -- plain local servers stand in for LAN services.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeDgram from "node:dgram";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeURL from "node:url";

import { resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as ExportFile from "./exportFile.ts";
import * as HeadlessChrome from "./headlessChrome.ts";
import * as HtmlRender from "./HtmlRender.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import { scratchFolderRootOf } from "../project/ManagedProjectFolders.ts";
import * as PreviewBrowser from "../preview/PreviewBrowser.ts";

const TEST_BROWSER_ENV = "AHRENA_CODE_TEST_HEADLESS_SHELL";

const layerHtmlRender = (
  executable?: string,
  installed: Effect.Effect<Option.Option<string>> = Effect.succeed(
    Option.fromUndefinedOr(executable),
  ),
) =>
  HtmlRender.layer.pipe(
    Layer.provideMerge(ThreadViewers.layer),
    Layer.provide(
      Layer.succeed(
        PreviewBrowser.PreviewBrowser,
        PreviewBrowser.PreviewBrowser.of({
          executable:
            executable === undefined
              ? Effect.die("This test has no preview browser.")
              : Effect.succeed(executable),
          installed,
        }),
      ),
    ),
    Layer.provideMerge(McpProviderSessions.layer),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-html-render-" })),
    Layer.provideMerge(NodeServices.layer),
  );
const layerTest = layerHtmlRender();

const PDF_SIGNATURE = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("HtmlRender", () => {
  it.effect("refuses to read an existing local image for a caller without local images", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-images-" });
      const png = path.join(directory, "private.png");
      yield* fileSystem.writeFile(png, PNG_BYTES);

      for (const html of [`<img src="${png}">`, `<p title="<head>">"${png}"</p>`]) {
        const error = yield* htmlRender.prepare(html, false).pipe(Effect.flip);
        expect(error._tag, html).toBe("HtmlRenderLocalImagesDeniedError");
      }
      yield* htmlRender.prepare(`<div title="Saved to '/t3-missing/a.png'"></div>`, false);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("inlines local images by absolute path and leaves URLs and relative paths alone", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-images-" });
      const png = path.join(directory, "shot.png");
      const ampersandPng = path.join(directory, "a&b.png");
      const copyPng = path.join(directory, "a&copy.png");
      const literalEntityPng = path.join(directory, "a&amp;b.png");
      const svg = path.join(directory, "logo.svg");
      const encodedPng = path.join(directory, "sh%6Ft.png");
      const literalPercent = path.join(directory, "100%25.png");
      const ampersandPngBytes = new Uint8Array([...PNG_BYTES, 0x01]);
      const commented = `<!-- 📸\r\n<img src="/t3-missing/shot.png"> -->`;
      const quotedInText = `<p>Saved as "${png}"; delete '/t3-missing/old.png' first.</p>`;
      const quotedInAttr = `<div title="Saved as '${png}' or url(/t3-missing/old.png)" alt="/t3-missing/whole.png">Done</div>`;
      yield* fileSystem.writeFile(png, PNG_BYTES);
      yield* fileSystem.writeFile(ampersandPng, ampersandPngBytes);
      yield* fileSystem.writeFile(copyPng, PNG_BYTES);
      yield* fileSystem.writeFile(literalEntityPng, PNG_BYTES);
      yield* fileSystem.writeFile(literalPercent, PNG_BYTES);
      yield* fileSystem.writeFileString(svg, "<svg/>");
      const kept = [
        "https://example.com/a.png",
        "//cdn.example.com/b.png",
        "./c.png",
        "data:image/png;base64,AAAA",
      ];

      const prepared = yield* htmlRender.prepare(
        [
          "<!doctype html><html><head><title>Shots</title></head><body>",
          `${commented}<img src="${path.join(directory, "sh&#111;t.png")}"><img src="${encodedPng}"><img src="${svg}#svgView(viewBox(0,0,64,64))"><div style="background:url(${svg})"></div><div style="background:url(${svg}#mark)"></div>`,
          `<img src="${literalEntityPng}"><div style="background:url(${literalEntityPng})"></div>`,
          `<img alt="literal ampersand" src="${path.join(directory, "a&amp;copy.png")}">`,
          `<style>.shot{background:url(${literalEntityPng})}</style>`,
          `${quotedInText}${quotedInAttr}<style data-base=/assets/>.hero{background:url(${png})}</style>`,
          `<textarea title="Saved to '/t3-missing/attr.png'" style="background:url(${png})">Notes</textarea>`,
          `<svg xmlns="http://www.w3.org/2000/svg"><title/></svg><img alt="after svg" src="${png}">`,
          `<!--><img src="${png}"><!-- note --!><img src="${png}">`,
          `<script>const marker = '<!--'; const shots = ['${png}', \`${svg}\`, '${literalPercent}', '${literalEntityPng}'];</script>`,
          ...kept.map((src) => `<img src="${src}">`),
          "</body></html>",
        ].join(""),
        true,
      );

      const pngUri = `data:image/png;base64,${Base64.encode(PNG_BYTES)}`;
      const ampersandPngUri = `data:image/png;base64,${Base64.encode(ampersandPngBytes)}`;
      const svgUri = `data:image/svg+xml;base64,${Base64.encode("<svg/>")}`;
      expect(prepared).toContain(`${commented}<img src="${pngUri}"><img src="${pngUri}">`);
      expect(prepared).toContain(`<img src="${ampersandPngUri}">`);
      expect(prepared).toContain(`<img alt="literal ampersand" src="${pngUri}">`);
      expect(prepared).toContain(`<img src="${svgUri}#svgView(viewBox(0,0,64,64))">`);
      expect(prepared).toContain(`<!--><img src="${pngUri}"><!-- note --!><img src="${pngUri}">`);
      expect(prepared).toContain(`url(${svgUri})`);
      expect(prepared).toContain(`url(${svgUri}#mark)`);
      expect(prepared).toContain(`<div style="background:url(${ampersandPngUri})"></div>`);
      expect(prepared).toContain(`<style>.shot{background:url(${pngUri})}</style>`);
      expect(prepared).toContain(
        `${quotedInText}${quotedInAttr}<style data-base=/assets/>.hero{background:url(${pngUri})}</style>`,
      );
      expect(prepared).toContain(`['${pngUri}', \`${svgUri}\`, '${pngUri}', '${pngUri}']`);
      expect(prepared).toContain(
        `<textarea title="Saved to '/t3-missing/attr.png'" style="background:url(${pngUri})">Notes</textarea>`,
      );
      expect(prepared).toContain(`<img alt="after svg" src="${pngUri}">`);
      expect(prepared.replace(quotedInText, "").replace(quotedInAttr, "")).not.toContain(directory);
      for (const src of kept) expect(prepared).toContain(`<img src="${src}">`);
      expect(prepared.indexOf("<head>")).toBeLessThan(prepared.indexOf('<style id="t3-theme">'));
      expect(prepared.indexOf('<style id="t3-theme">')).toBeLessThan(prepared.indexOf("<title>"));
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("rejects viewport height units, which make the fitted frame grow without end", () =>
    Effect.gen(function* () {
      const htmlRender = yield* HtmlRender.HtmlRender;
      for (const page of [
        "<style>main{min-height:100vh}</style>",
        "<style media=screen>main{height: calc(100dvh - 2rem)}",
        '<style media="(width > 400px)">main{height:100vh}</style>',
        "<div style='top:.5svh'></div>",
        "<div style=height:100vh></div>",
        "<style>main{min-height:100vmax}</style>",
        "<div style='height:calc(100dvmax - 1rem)'></div>",
        "<style>main{block-size:100vb}</style>",
        "<div style='margin-top:-50vh'></div>",
        "<style-guide style='height:100vh'><p>hi</p></style-guide>",
        "<script>box.innerHTML = \"<div style='height:100vh'></div>\";</script>",
        '<script type="text/plain" style="display:block;height:100vh">example</script>',
        `<div title=it's style="height:100vh">hi</div>`,
        '<div data-x=foo="bar style="height:100vh">hi</div>',
        "<main style='min-height:+100vh'></main>",
        "<main style='min-height:1e2vh'></main>",
        "<style>main{min-height:1e+2vh}</style>",
        '<style>p::after{content:"\\\\"}main{height:100vh}</style>',
        "<style>/* don't */main{height:100vh}/* it's */</style>",
        "<style>main{height:/* full */100vh}</style>",
        "<style>p{font:14px/3vh sans-serif}</style>",
        `<main style="height:/* full */100vh">x</main>`,
        "<style>main{background:url(https://example.com/*);height:100vh}</style>",
        "<style>.x\\'y{height:100vh;--label:'ok'}</style>",
        `<main style="--a:&quot;'&quot;;height:100vh;--b:&quot;'&quot;">x</main>`,
        `<script>document.write("<style>" + 'main{height:100vh}' + "</style>");</script>`,
      ]) {
        const error = yield* htmlRender.prepare(page, true).pipe(Effect.flip);
        expect(error).toBeInstanceOf(HtmlRender.HtmlRenderViewportHeightError);
      }
      yield* htmlRender.prepare(
        '<style>main{width:100vw;height:320px}</style><img src="data:image/png;base64,AB1vh+2vh/3vhC"><div style="background:url(&quot;data:image/png;base64,AB1vh+2vh/3vhC&quot;)"></div>',
        true,
      );
      yield* htmlRender.prepare(
        '<style>.h-100vmax,.min-h-100vb,.h\\+100vh,.h\\/100vh{height:200px}</style><main class="h-100vmax">hi</main>',
        true,
      );
      yield* htmlRender.prepare(
        "<p>Avoid 100vh here.</p><!-- <div style=\"height:100vh\"></div> --><script>const unit = '100vh';</script>",
        true,
      );
      yield* htmlRender.prepare(
        "<!doctype html><html><body><style-guide><p>Avoid 100vh here.</p></style-guide></body></html>",
        true,
      );
      yield* htmlRender.prepare(
        "<style-guide title=\"Example style='height:100vh'\">ok</style-guide>",
        true,
      );
      yield* htmlRender.prepare(
        "<script>const markup = '<!-- <div style=\"height:100vh\"></div> -->';</script>",
        true,
      );
      yield* htmlRender.prepare(`<style>${"1".repeat(200_000)}vx</style>`, true);
      yield* htmlRender.prepare(
        `<style>p::after{content:"\\"100vh\\""}</style><p>Unit: </p>`,
        true,
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("lists every local image it cannot read", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-images-" });
      const folder = path.join(directory, "folder.png");
      yield* fileSystem.makeDirectory(folder);
      const missing = path.join(directory, "missing.jpg");
      const missingSvg = path.join(directory, "missing.svg");
      const secret = path.join(directory, "secret.png");
      yield* fileSystem.writeFileString(secret, "API_KEY=abc123");
      const report = path.join(directory, "report.svg");
      yield* fileSystem.writeFileString(report, "<!doctype html><body><svg></svg>API_KEY=abc123");
      const config = path.join(directory, "config.svg");
      yield* fileSystem.writeFileString(
        config,
        '<!DOCTYPE config [<!ENTITY a "a"><!ENTITY b "]><svg/>">]><config>API_KEY=abc123</config>',
      );
      const stalling = path.join(directory, "stalling.svg");
      yield* fileSystem.writeFileString(stalling, `${"<?p?>".repeat(40)}<config><svg/></config>`);
      const unclosed = path.join(directory, "unclosed.svg");
      yield* fileSystem.writeFileString(unclosed, '<!DOCTYPE svg [<!ENTITY a "x><svg/>');
      const upper = path.join(directory, "upper.svg");
      yield* fileSystem.writeFileString(upper, "<SVG/>API_KEY=abc123");
      const longer = path.join(directory, "longer.svg");
      yield* fileSystem.writeFileString(longer, "<svg\u00e9/>API_KEY=abc123");

      const error = yield* htmlRender
        .prepare(
          `<img title="<!--" src="${missing}"><img src="${missingSvg}#svgView(viewBox(0,0,64,64))"><img src='${folder}'><img src="C:\\nope\\shot.webp"><img src="${secret}"><img src="${report}"><img src="${config}"><img src="${stalling}"><img src="${unclosed}"><img src="${upper}"><img src="${longer}"><img src="/%2Fattacker/share/shot.png">`,
          true,
        )
        .pipe(Effect.flip);

      expect(error).toBeInstanceOf(HtmlRender.HtmlRenderImagesNotFoundError);
      expect(error._tag === "HtmlRenderImagesNotFoundError" && error.paths).toEqual([
        missing,
        missingSvg,
        folder,
        "C:\\nope\\shot.webp",
        secret,
        report,
        config,
        stalling,
        unclosed,
        upper,
        longer,
        "/%2Fattacker/share/shot.png",
      ]);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("publishes the prepared page as an html thread attachment", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const config = yield* ServerConfig.ServerConfig;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const threadId = ThreadId.make("thread-html-render");
      const session = {
        environmentId: EnvironmentId.make("html-render-environment"),
        threadId,
        providerSessionId: "first-credential",
        providerInstanceId: ProviderInstanceId.make("claude"),
        endpoint: "http://localhost:8311/mcp",
        authorizationHeader: "Bearer first-token",
        browserToolsAvailable: false,
      };
      yield* mcpSessions.set(session);

      const reference = yield* htmlRender.publish({
        localImages: true,
        threadId,
        html: `<p>Quarterly revenue</p>${" ".repeat(8_000)}`,
        title: "  Revenue  ",
        height: 9_000,
      });

      expect(reference).toEqual({
        attachmentId: expect.any(String),
        title: "Revenue",
        height: 2_000,
      });
      const stored = resolveAttachmentPathById({
        attachmentsDir: config.attachmentsDir,
        attachmentId: reference.attachmentId,
      });
      expect(stored?.endsWith(".html")).toBe(true);
      const html = yield* fileSystem.readFileString(stored ?? "");
      expect(html).toContain('<style id="t3-theme">');
      expect(html).toContain("<p>Quarterly revenue</p>");
      // Antigravity reports the call without its result, so the thread's
      // provider session keeps the page for one call with these arguments.
      const page = {
        html: `<p>Quarterly revenue</p>${" ".repeat(8_000)}`,
        title: "  Revenue  ",
        height: 9_000,
      };
      expect(
        yield* mcpSessions.takeHtmlRender(threadId, {
          ...page,
          html: page.html.replace("revenue", "expense"),
        }),
      ).toBe(undefined);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(reference);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toBe(undefined);
      const reused = yield* htmlRender.publish({ localImages: true, threadId, ...page });
      yield* mcpSessions.set({ ...session, browserToolsAvailable: true });
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(reused);
      const first = yield* htmlRender.publish({ localImages: true, threadId, ...page });
      const second = yield* htmlRender.publish({ localImages: true, threadId, ...page });
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(first);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(second);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toBe(undefined);

      yield* htmlRender.publish({ localImages: true, threadId, ...page });
      yield* mcpSessions.set({
        ...session,
        providerSessionId: "replacement-credential",
        providerInstanceId: ProviderInstanceId.make("antigravity"),
        authorizationHeader: "Bearer replacement-token",
      });
      const replacement = yield* htmlRender.publish({ localImages: true, threadId, ...page });
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(replacement);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toBe(undefined);
      // Clearing the thread's MCP session drops the pages it kept.
      yield* htmlRender.publish({ localImages: true, threadId, ...page });
      yield* mcpSessions.clear(threadId);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toBe(undefined);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("publishes a page from an .html file as a snapshot that path calls recover", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      const threadId = ThreadId.make("thread-html-path");
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-page-" });
      const file = path.join(directory, "report.html");
      yield* fileSystem.writeFileString(file, "<!doctype html><p>First draft</p>");
      const page = { path: file, title: "Report", height: 300 };

      const first = yield* htmlRender.publish({ localImages: true, threadId, ...page });
      yield* fileSystem.writeFileString(file, "<!doctype html><p>Second draft</p>");
      const second = yield* htmlRender.publish({ localImages: true, threadId, ...page });
      const inline = { html: "<!doctype html><p>First draft</p>", title: "Report", height: 300 };
      const inlineReference = yield* htmlRender.publish({ localImages: true, threadId, ...inline });

      const stored = yield* fileSystem.readFileString(
        resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId: first.attachmentId,
        }) ?? "",
      );
      expect(stored).toContain("<p>First draft</p>");
      expect(yield* mcpSessions.takeHtmlRender(threadId, { ...page, path: `${file}x` })).toBe(
        undefined,
      );
      for (const html of [inline.html, false]) {
        expect(yield* mcpSessions.takeHtmlRender(threadId, { ...page, html })).toBe(undefined);
      }
      expect(yield* mcpSessions.takeHtmlRender(threadId, { ...inline, path: null })).toEqual(
        inlineReference,
      );
      expect(yield* mcpSessions.takeHtmlRender(threadId, { ...page, html: null })).toEqual(first);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toEqual(second);
      expect(yield* mcpSessions.takeHtmlRender(threadId, page)).toBe(undefined);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("refuses anything but a regular, singly linked .html file of at most 25 MiB", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const threadId = ThreadId.make("thread-html-path-guard");
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-page-" });
      const secret = path.join(directory, "id_rsa");
      yield* fileSystem.writeFileString(secret, "PRIVATE KEY");
      const page = path.join(directory, "page.html");
      yield* fileSystem.writeFileString(page, "<!doctype html><p>linked</p>");
      const hardLinked = path.join(directory, "linked.html");
      yield* fileSystem.link(page, hardLinked);
      // `mv .env renamed.html` keeps one link and an .html name; only its bytes give it away.
      const renamed = path.join(directory, "renamed.html");
      yield* fileSystem.writeFileString(renamed, "API_KEY=abc123\n");
      const folder = path.join(directory, "folder.html");
      yield* fileSystem.makeDirectory(folder);
      const internal = path.join(config.secretsDir, "page.html");
      yield* fileSystem.makeDirectory(config.secretsDir, { recursive: true });
      yield* fileSystem.writeFileString(internal, "<!doctype html><p>internal</p>");

      for (const file of [
        "page.html",
        "//attacker/share/page.html",
        secret,
        hardLinked,
        renamed,
        folder,
        internal,
      ]) {
        const error = yield* htmlRender
          .publish({ localImages: true, threadId, path: file, title: "X", height: 200 })
          .pipe(Effect.flip);
        expect(error, file).toBeInstanceOf(HtmlRender.HtmlRenderFileError);
      }
      const huge = path.join(directory, "huge.html");
      yield* fileSystem.writeFileString(huge, "");
      yield* fileSystem.truncate(huge, 25 * 1024 * 1024 + 1);
      const tooLarge = yield* htmlRender
        .publish({ localImages: true, threadId, path: huge, title: "X", height: 200 })
        .pipe(Effect.flip);
      expect(tooLarge).toBeInstanceOf(HtmlRender.HtmlRenderFileTooLargeError);
      expect(tooLarge.message).toBe(`${huge} is 25.1 MiB; a page must be at most 25.0 MiB.`);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("tells a missing page apart from a page that is not a full document", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const threadId = ThreadId.make("thread-html-path-missing");
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-page-" });
      const missing = path.join(directory, "missing.html");
      const fragment = path.join(directory, "fragment.html");
      yield* fileSystem.writeFileString(fragment, "<p>hi</p>");

      const publish = (file: string) =>
        htmlRender
          .publish({ localImages: true, threadId, path: file, title: "X", height: 200 })
          .pipe(Effect.flip);
      const missingError = yield* publish(missing);
      const fragmentError = yield* publish(fragment);

      expect(missingError.message).toMatch(/does not exist|not found/i);
      expect(fragmentError.message).not.toMatch(/does not exist|not found/i);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect.skipIf(!symlinksSupported)("refuses an .html symlink to another file", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-page-" });
      const secret = path.join(directory, "id_rsa");
      yield* fileSystem.writeFileString(secret, "PRIVATE KEY");
      const symlinked = path.join(directory, "symlinked.html");
      yield* fileSystem.symlink(secret, symlinked);

      const error = yield* htmlRender
        .publish({
          localImages: true,
          threadId: ThreadId.make("thread-html-path-link"),
          path: symlinked,
          title: "X",
          height: 200,
        })
        .pipe(Effect.flip);

      expect(error).toBeInstanceOf(HtmlRender.HtmlRenderFileError);
    }).pipe(Effect.provide(layerTest)),
  );

  it.live("keeps every local file but the page itself out of the browser", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      yield* Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const htmlRender = yield* HtmlRender.HtmlRender;
        const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-files-" });
        const secret = path.join(directory, "secret.js");
        yield* fileSystem.writeFileString(secret, 'window.secret = "abc123";');
        const secretUrl = NodeURL.pathToFileURL(secret).href;

        const preview = yield* htmlRender.preview({
          localImages: true,
          html: [
            `<script src="${secretUrl}"></script>`,
            `<iframe src="${secretUrl}" onload="console.log('frame loaded')"></iframe>`,
            '<script>addEventListener("load", () => console.log("secret:", window.secret ?? "none"));</script>',
          ].join(""),
        });

        const texts = preview.consoleMessages.map((message) => message.text);
        expect(texts).toContain("secret: none");
        expect(texts.join(" ")).not.toContain("abc123");
      }).pipe(Effect.scoped, Effect.provide(layerHtmlRender(executable)));
    }),
  );

  it.live("keeps the page off this machine's local network", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      const requests: Array<string> = [];
      const server = yield* Effect.acquireRelease(
        Effect.callback<NodeHttp.Server>((resume) => {
          const listening = NodeHttp.createServer((request, response) => {
            requests.push(`${request.url} ${request.headers["sec-purpose"] ?? ""}`);
            response.end("<p>LOCAL</p>");
          });
          listening.listen(0, "127.0.0.1", () => resume(Effect.succeed(listening)));
        }),
        (listening) =>
          Effect.callback<void>((resume) => {
            listening.close(() => resume(Effect.void));
          }),
      );
      const datagrams: Array<string> = [];
      const udp = yield* Effect.acquireRelease(
        Effect.callback<NodeDgram.Socket>((resume) => {
          const socket = NodeDgram.createSocket("udp4");
          socket.on("message", (message) => datagrams.push(message.toString("hex")));
          socket.bind(0, "127.0.0.1", () => resume(Effect.succeed(socket)));
        }),
        (socket) =>
          Effect.callback<void>((resume) => {
            socket.close(() => resume(Effect.void));
          }),
      );
      const address = server.address();
      const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
      const stun = `stun:127.0.0.1:${udp.address().port}`;
      yield* Effect.gen(function* () {
        const htmlRender = yield* HtmlRender.HtmlRender;
        yield* htmlRender.preview({
          localImages: true,
          html: [
            `<img src="${origin}/x.png"><iframe src="${origin}/"></iframe>`,
            `<script type="speculationrules">{"prefetch":[{"source":"list","urls":["${origin}/prefetch"]}]}</script>`,
            `<script>fetch("${origin}/").catch(() => {}); new WebSocket("ws${origin.slice(4)}/socket");`,
            `try { const peer = new RTCPeerConnection({ iceServers: [{ urls: "${stun}" }] });`,
            `peer.createDataChannel("x"); peer.createOffer().then((offer) => peer.setLocalDescription(offer));`,
            `} catch {}`,
            `window.open("${origin}/popup"); location.href = "${origin}/navigate";</script>`,
          ].join(""),
        });
      }).pipe(Effect.provide(layerHtmlRender(executable)));
      expect(requests).toEqual([]);
      expect(datagrams).toEqual([]);
    }),
  );

  it.live("#501/AC-1 writes a non-empty PDF and PNG from a page, with page scripts off", (ctx) =>
    Effect.gen(function* () {
      const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
      if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
      yield* Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const htmlRender = yield* HtmlRender.HtmlRender;
        const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-export-" });
        const page = path.join(directory, "page.html");
        // `<p>hi</p>` alone hung the first hardened render: a script callback never ran.
        yield* fileSystem.writeFileString(
          page,
          '<!doctype html><html><body><p>hi</p><script>console.log("script ran")</script></body></html>',
        );

        const exported = yield* Effect.forEach(["pdf", "png"] as const, (format) =>
          htmlRender
            .exportDocument({
              path: page,
              format,
              outputPath: path.join(directory, `out.${format}`),
            })
            .pipe(Effect.map((result) => [format, result] as const)),
        );

        for (const [format, result] of exported) {
          const bytes = yield* fileSystem.readFile(result.path);
          expect(bytes.byteLength).toBeGreaterThan(0);
          expect(result.bytes).toBe(bytes.byteLength);
          const signature = format === "pdf" ? PDF_SIGNATURE : PNG_BYTES.slice(0, 4);
          expect(Array.from(bytes.subarray(0, 4))).toEqual(Array.from(signature));
          expect(result.consoleMessages.map((message) => message.text)).not.toContain("script ran");
        }
      }).pipe(Effect.scoped, Effect.provide(layerHtmlRender(executable)));
    }),
  );

  it.live(
    "#501/AC-5 keeps an exported page from opening any connection, by fetch or WebSocket",
    (ctx) =>
      Effect.gen(function* () {
        const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
        if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
        const sockets: Array<NodeNet.Socket> = [];
        const server = yield* Effect.acquireRelease(
          Effect.callback<NodeHttp.Server>((resume) => {
            const listening = NodeHttp.createServer((_request, response) => response.end("LOCAL"));
            // Any TCP connection counts, so a fetch, an upgrade and a subresource are all caught.
            listening.on("connection", (socket) => sockets.push(socket));
            listening.listen(0, "127.0.0.1", () => resume(Effect.succeed(listening)));
          }),
          (listening) =>
            Effect.callback<void>((resume) => {
              listening.closeAllConnections();
              listening.close(() => resume(Effect.void));
            }),
        );
        const address = server.address();
        const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
        yield* Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const htmlRender = yield* HtmlRender.HtmlRender;
          const directory = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-html-export-",
          });
          const html = [
            "<!doctype html><html><head>",
            `<link rel="stylesheet" href="${origin}/style.css">`,
            `<script src="${origin}/script.js"></script>`,
            `<script>fetch("${origin}/fetch").catch(() => {}); new WebSocket("ws${origin.slice(4)}/socket");</script>`,
            `</head><body><img src="${origin}/x.png"><iframe src="${origin}/frame"></iframe>`,
            `<iframe srcdoc="<script>fetch('${origin}/srcdoc')</script>"></iframe>`,
            `<iframe src="data:text/html,<script>new WebSocket('ws${origin.slice(4)}/data')</script>"></iframe></body></html>`,
          ].join("");

          for (const format of ["pdf", "png"] as const) {
            const exported = yield* htmlRender.exportDocument({
              html,
              format,
              outputPath: path.join(directory, `out.${format}`),
            });
            expect(exported.bytes).toBeGreaterThan(0);
          }
        }).pipe(Effect.scoped, Effect.provide(layerHtmlRender(executable)));
        expect(sockets).toHaveLength(0);
      }),
  );

  it.live(
    "#501/AC-5 runs no script in a sandboxed iframe that may be its own process, and opens no connection from it",
    (ctx) =>
      Effect.gen(function* () {
        const executable = (yield* HostProcess.Environment)[TEST_BROWSER_ENV];
        if (!executable) return ctx.skip(`Set ${TEST_BROWSER_ENV} to run this test.`);
        const sockets: Array<NodeNet.Socket> = [];
        const server = yield* Effect.acquireRelease(
          Effect.callback<NodeHttp.Server>((resume) => {
            const listening = NodeHttp.createServer((_request, response) => response.end("LOCAL"));
            listening.on("connection", (socket) => sockets.push(socket));
            listening.listen(0, "127.0.0.1", () => resume(Effect.succeed(listening)));
          }),
          (listening) =>
            Effect.callback<void>((resume) => {
              listening.closeAllConnections();
              listening.close(() => resume(Effect.void));
            }),
        );
        const address = server.address();
        const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
        yield* Effect.gen(function* () {
          const fileSystem = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const htmlRender = yield* HtmlRender.HtmlRender;
          const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-oopif-" });
          // The frame paints itself red from a script, and reaches out before and after. Its pixels are
          // in the capture, so a script that ran in any process shows in the bytes: the same page with
          // an inert element in place of the script must be byte for byte the same capture.
          const page = (body: string) =>
            [
              '<!doctype html><html><body style="margin:0">',
              '<iframe sandbox="allow-scripts" style="border:0;width:300px;height:200px" srcdoc="',
              "<body style=&quot;margin:0;background:white&quot;>",
              body,
              '</body>"></iframe></body></html>',
            ].join("");
          const script = [
            "<script>",
            `fetch(&quot;${origin}/frame&quot;).catch(function(){});`,
            `new Image().src=&quot;${origin}/frame.png&quot;;`,
            "document.body.style.background=&quot;rgb(255,0,0)&quot;;",
            "</script>",
          ].join("");
          const capture = (name: string, html: string) =>
            htmlRender
              .exportDocument({ html, format: "png", outputPath: path.join(directory, name) })
              .pipe(Effect.flatMap((exported) => fileSystem.readFile(exported.path)));

          const inert = yield* capture("inert.png", page("<i hidden></i>"));
          const scripted = yield* capture("scripted.png", page(script));
          expect(inert.byteLength).toBeGreaterThan(0);
          expect(Buffer.from(scripted).equals(Buffer.from(inert))).toBe(true);
        }).pipe(Effect.scoped, Effect.provide(layerHtmlRender(executable)));
        expect(sockets).toHaveLength(0);
      }),
  );

  it.effect("#501/AC-3 refuses an export outside the write roots, before any browser starts", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-refused-" });
      const checkout = path.join(directory, "checkout");
      yield* fileSystem.makeDirectory(path.join(checkout, ".git"), { recursive: true });
      yield* fileSystem.makeDirectory(path.join(directory, ".claude"), { recursive: true });
      const html = "<!doctype html><p>hi</p>";
      const page = path.join(directory, "page.html");
      const insidePage = path.join(checkout, "page.html");
      const hiddenPage = path.join(directory, ".claude", "page.html");
      yield* Effect.forEach([page, insidePage, hiddenPage], (file) =>
        fileSystem.writeFileString(file, html),
      );
      const refusals = [
        // Each of these would reach the browser if the policy let it through: the test has none.
        { path: insidePage, outputPath: path.join(directory, "a.pdf"), role: "page" },
        { path: hiddenPage, outputPath: path.join(directory, "b.pdf"), role: "page" },
        { path: page, outputPath: path.join(checkout, "c.pdf"), role: "output" },
        { path: page, outputPath: path.join(directory, "api-token.pdf"), role: "output" },
        { path: page, outputPath: path.join(directory, ".claude", "d.pdf"), role: "output" },
        { path: page, outputPath: path.join(directory, "e.html"), role: "output" },
        { path: page, outputPath: "/etc/f.pdf", role: "output" },
        { path: "/etc/hosts.html", outputPath: path.join(directory, "g.pdf"), role: "page" },
        // `~/` is expanded as the guard expands it, so these are judged, not called relative.
        { path: page, outputPath: "~/.ssh/i.pdf", role: "output" },
        { path: "~/.claude/j.html", outputPath: path.join(directory, "j.pdf"), role: "page" },
      ] as const;

      for (const refusal of refusals) {
        const error = yield* htmlRender
          .exportDocument({ path: refusal.path, outputPath: refusal.outputPath, format: "pdf" })
          .pipe(Effect.flip);
        expect(error, refusal.outputPath).toBeInstanceOf(HtmlRender.HtmlExportPathRefusedError);
        expect(error).toMatchObject({ role: refusal.role });
      }
      // Nothing was created by any refused export.
      expect(yield* fileSystem.readDirectory(directory)).toEqual(
        expect.arrayContaining([".claude", "checkout", "page.html"]),
      );
      expect(yield* fileSystem.exists(path.join(directory, "a.pdf"))).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "#501/AC-3 judges a scratch folder as a root only for the calling chat's own working directory",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const config = yield* ServerConfig.ServerConfig;
        const htmlRender = yield* HtmlRender.HtmlRender;
        // The test's base directory sits in the process temporary directory, itself a write root, so
        // the temporary directory is moved elsewhere to leave the scratch folders as the only roots.
        const elsewhere = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-tmp-" });
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, elsewhere);
          }),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        );
        const scratch = scratchFolderRootOf(config.baseDir);
        const mine = path.join(scratch, "2026-12-15-my-report-1a2b");
        const other = path.join(scratch, "2026-12-15-other-chat-3c4d");
        yield* Effect.forEach([mine, other], (directory) =>
          fileSystem.makeDirectory(directory, { recursive: true }),
        );
        const html = "<!doctype html><p>hi</p>";
        const minePage = path.join(mine, "page.html");
        const otherPage = path.join(other, "page.html");
        yield* Effect.forEach([minePage, otherPage], (file) =>
          fileSystem.writeFileString(file, html),
        );
        // A taken output stops a judged-allowed export before any browser starts, so it shows the
        // judgement let the paths through without a browser in this test.
        const taken = path.join(mine, "taken.pdf");
        yield* fileSystem.writeFileString(taken, "mine");

        const refusals = [
          { path: otherPage, outputPath: path.join(mine, "a.pdf"), role: "page" },
          { path: minePage, outputPath: path.join(other, "b.pdf"), role: "output" },
        ] as const;
        for (const refusal of refusals) {
          const error = yield* htmlRender
            .exportDocument({ ...refusal, format: "pdf", cwd: mine })
            .pipe(Effect.flip);
          expect(error, refusal.outputPath).toBeInstanceOf(HtmlRender.HtmlExportPathRefusedError);
          expect(error).toMatchObject({ role: refusal.role });
        }
        // The caller's own folder is a root.
        const own = yield* htmlRender
          .exportDocument({ path: minePage, outputPath: taken, format: "pdf", cwd: mine })
          .pipe(Effect.flip);
        expect(own).toBeInstanceOf(ExportFile.HtmlExportOutputExistsError);
        // A caller whose working directory is no scratch child, or is unknown, has no scratch root.
        for (const cwd of [undefined, path.join(elsewhere, "work"), scratch]) {
          const error = yield* htmlRender
            .exportDocument({ path: minePage, outputPath: taken, format: "pdf", cwd })
            .pipe(Effect.flip);
          expect(error, String(cwd)).toBeInstanceOf(HtmlRender.HtmlExportPathRefusedError);
        }
        expect(yield* fileSystem.exists(path.join(other, "b.pdf"))).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("#501/AC-3 names a relative path as not absolute, before any browser starts", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-relative-" });
      const page = path.join(directory, "page.html");
      yield* fileSystem.writeFileString(page, "<!doctype html><p>hi</p>");
      const cases = [
        { path: "page.html", outputPath: path.join(directory, "a.pdf"), role: "page" },
        { path: page, outputPath: "a.pdf", role: "output" },
        { path: page, outputPath: "./a.pdf", role: "output" },
        { path: page, outputPath: "~root/a.pdf", role: "output" },
        { path: "file:///etc/hosts.html", outputPath: path.join(directory, "a.pdf"), role: "page" },
      ] as const;

      for (const refusal of cases) {
        const error = yield* htmlRender
          .exportDocument({ path: refusal.path, outputPath: refusal.outputPath, format: "pdf" })
          .pipe(Effect.flip);
        expect(error, refusal.outputPath).toBeInstanceOf(HtmlRender.HtmlExportPathNotAbsoluteError);
        expect(error).toMatchObject({ role: refusal.role });
        expect(error.message).toContain("is not an absolute path");
        expect(error.message).toContain("/Users/<you>/Downloads/report.pdf");
        expect(error.message).not.toContain("is not a place an export may");
      }
      expect(yield* fileSystem.readDirectory(directory)).toEqual(["page.html"]);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "#501/AC-4 refuses an output that exists, or is a symlink, before any browser starts",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const htmlRender = yield* HtmlRender.HtmlRender;
        const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-taken-" });
        const taken = path.join(directory, "taken.pdf");
        yield* fileSystem.writeFileString(taken, "mine");
        const outputs = [taken];
        if (symlinksSupported) {
          const link = path.join(directory, "link.pdf");
          yield* fileSystem.symlink(taken, link);
          outputs.push(link);
        }

        for (const outputPath of outputs) {
          const error = yield* htmlRender
            .exportDocument({ html: "<!doctype html><p>hi</p>", outputPath, format: "pdf" })
            .pipe(Effect.flip);
          expect(error).toBeInstanceOf(ExportFile.HtmlExportOutputExistsError);
        }
        expect(yield* fileSystem.readFileString(taken)).toBe("mine");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.live("fails a render that does not finish in its timeout, with a clear message", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-hang-" });
      // A browser that starts and never answers over the debugging pipe.
      const hanging = path.join(directory, "browser");
      yield* fileSystem.writeFileString(hanging, "#!/bin/sh\nexec sleep 600\n");
      yield* fileSystem.chmod(hanging, 0o755);

      const error = yield* HeadlessChrome.exportHtml({
        executable: hanging,
        noSandbox: true,
        html: "<!doctype html><p>hi</p>",
        format: "pdf",
        timeout: "300 millis",
      }).pipe(Effect.flip);

      expect(error).toBeInstanceOf(HeadlessChrome.HtmlRenderBrowserError);
      expect(error.message).toMatch(/did not finish rendering within/i);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("reads HTML files and inlines images from paths with spaces and file:/// URIs", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const threadId = ThreadId.make("thread-html-spaces");
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-spaces-" });
      const spacedDir = path.join(root, "John Doe");
      yield* fileSystem.makeDirectory(spacedDir, { recursive: true });
      const png = path.join(spacedDir, "my chart.png");
      const page = path.join(spacedDir, "my report.html");
      yield* fileSystem.writeFile(png, PNG_BYTES);
      const pngFileUrl = NodeURL.pathToFileURL(png).href;
      const pageFileUrl = NodeURL.pathToFileURL(page).href;
      const html = `<!doctype html><html><head><style>.a{background:url(${png})}</style></head><body><img src="${pngFileUrl}"></body></html>`;
      yield* fileSystem.writeFileString(page, html);

      const expectedDataUri = `data:image/png;base64,${Base64.encode(PNG_BYTES)}`;
      const longUnicodePage = path.join(spacedDir, `${"中".repeat(40)}.html`);
      yield* fileSystem.writeFileString(longUnicodePage, html);
      for (const pageRef of [page, pageFileUrl, NodeURL.pathToFileURL(longUnicodePage).href]) {
        const published = yield* htmlRender.publish({
          localImages: true,
          threadId,
          path: pageRef,
          title: "Spaced Report",
          height: 300,
        });
        const storedPath = resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId: published.attachmentId,
        });
        expect(storedPath).not.toBeNull();
        const storedHtml = yield* fileSystem.readFileString(storedPath!);
        expect(storedHtml).toContain(`background:url(${expectedDataUri})`);
        expect(storedHtml).toContain(`<img src="${expectedDataUri}">`);
      }

      const uncHtml = `<img src="file:///\\server/share/a.png">`;
      expect(yield* htmlRender.prepare(uncHtml, true)).toContain(uncHtml);
    }).pipe(Effect.provide(layerTest)),
  );

  // A browser that records how it was started and never answers over the debugging pipe. The arguments
  // go through a FIFO, so the test reads them once the browser wrote them, without polling.
  const recordedPreviewArgs = (request: { readonly network?: "public" | "none" }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-html-args-" });
      const argsFile = path.join(directory, "args.txt");
      yield* spawner.exitCode(ChildProcess.make("mkfifo", [argsFile]));
      const recorder = path.join(directory, "browser");
      yield* fileSystem.writeFileString(
        recorder,
        `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\nexec sleep 600\n`,
      );
      yield* fileSystem.chmod(recorder, 0o755);
      return yield* Effect.gen(function* () {
        const htmlRender = yield* HtmlRender.HtmlRender;
        const previewing = yield* Effect.forkChild(
          htmlRender
            .preview({ localImages: false, html: "<p>hi</p>", ...request })
            .pipe(Effect.ignore),
        );
        const args = (yield* fileSystem.readFileString(argsFile)).split("\n");
        yield* Fiber.interrupt(previewing);
        return args;
      }).pipe(Effect.provide(layerHtmlRender(recorder)));
    });

  it.live("#536/AC-1 gives a preview asked for no network a browser with no route out", () =>
    Effect.gen(function* () {
      const args = yield* recordedPreviewArgs({ network: "none" });
      expect(args).toContain("--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("#536/AC-1 keeps the public proxy for a preview that names no network", () =>
    Effect.gen(function* () {
      const args = yield* recordedPreviewArgs({});
      expect(args.some((arg) => arg.startsWith("--host-resolver-rules="))).toBe(false);
      expect(args.some((arg) => arg.startsWith("--proxy-server="))).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
