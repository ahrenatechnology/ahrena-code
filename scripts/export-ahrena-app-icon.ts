import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import { Command } from "effect/cli";
import sharp from "sharp";

import { encodePngIco, WINDOWS_ICON_SIZES } from "./lib/icon-export.ts";

class AppIconRenderError extends Schema.TaggedError<
  AppIconRenderError,
  { readonly brand: unique symbol }
>()("AppIconRenderError", { cause: Schema.Unknown }) {}

export const exportAhrenaAppIcon = Effect.fn("exportAhrenaAppIcon")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const source = new URL("../ahrena/brand/app-icon.svg", import.meta.url).pathname;
  const output = new URL("../ahrena/brand/generated/", import.meta.url).pathname;
  const png = yield* Effect.tryPromise({
    try: () => sharp(source).resize(1024, 1024).png().toBuffer(),
    catch: (cause) => new AppIconRenderError({ cause }),
  });
  yield* fs.writeFile(`${output}app-icon-1024.png`, png);
  const images = yield* Effect.forEach(WINDOWS_ICON_SIZES, (size) =>
    Effect.tryPromise({
      try: async () => ({
        size,
        contents: await sharp(source).resize(size, size).png().toBuffer(),
      }),
      catch: (cause) => new AppIconRenderError({ cause }),
    }),
  );
  yield* fs.writeFile(`${output}app-icon-windows.ico`, encodePngIco(images));
});

if (import.meta.main) {
  Command.run(Command.make("export-ahrena-app-icon", {}, exportAhrenaAppIcon), {
    version: "0.0.0",
  }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
}
