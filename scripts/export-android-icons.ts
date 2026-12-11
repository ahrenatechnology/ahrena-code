#!/usr/bin/env node
// Render the approved Ahrena artwork inside Android's adaptive-icon safe area.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import sharp from "sharp";

export class AndroidIconRenderError extends Schema.TaggedError<AndroidIconRenderError>()(
  "AndroidIconRenderError",
  { layer: Schema.String, cause: Schema.Defect() },
) {}

const exportAndroidIcons = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve(import.meta.dirname, "..");
  const source = yield* fs.readFileString(path.join(root, "ahrena/brand/logo.svg"));
  const mark = source.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
  const monochrome = mark.replace(/<rect[^>]*\/>/, "").replace(/#[0-9a-f]{6}/gi, "#ffffff");
  const canvas = (body: string) =>
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><g transform="translate(8 8)">${body}</g></svg>`;
  const background =
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="#f47720"/></svg>';
  for (const [name, svg, size] of [
    ["android-icon-foreground.png", canvas(mark), 432],
    ["android-icon-mark.png", canvas(monochrome), 432],
    ["android-notification-icon.png", canvas(monochrome), 96],
    ["android-icon-background-dev.png", background, 432],
    ["android-icon-background-nightly.png", background, 432],
  ] as const) {
    const png = yield* Effect.tryPromise({
      try: () => sharp(Buffer.from(svg)).resize(size, size).png().toBuffer(),
      catch: (cause) => new AndroidIconRenderError({ layer: name, cause }),
    });
    yield* fs.writeFile(path.join(root, "apps/mobile/assets", name), png);
    yield* Console.log(`wrote apps/mobile/assets/${name}`);
  }
});

if (import.meta.main)
  exportAndroidIcons.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
