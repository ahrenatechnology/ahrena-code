import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ExportFile from "./exportFile.ts";

const BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46]);

describe("exportFile", () => {
  it.effect("#501/AC-4 writes a new file and leaves an existing one untouched", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-export-file-" });
      const fresh = path.join(directory, "fresh.pdf");
      const taken = path.join(directory, "taken.pdf");
      yield* fileSystem.writeFileString(taken, "mine");

      yield* ExportFile.createNewFile(fresh, BYTES);
      const error = yield* ExportFile.createNewFile(taken, BYTES).pipe(Effect.flip);

      expect(Array.from(yield* fileSystem.readFile(fresh))).toEqual(Array.from(BYTES));
      expect(error).toBeInstanceOf(ExportFile.HtmlExportOutputExistsError);
      expect(yield* fileSystem.readFileString(taken)).toBe("mine");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("#501/AC-4 never replaces a file that appears while the render runs", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-export-file-" });
      const output = path.join(directory, "report.pdf");
      // The competing file lands after the render has started and before its bytes are written.
      const render = fileSystem
        .writeFileString(output, "created during the render")
        .pipe(Effect.as(BYTES));

      const error = yield* ExportFile.renderToNewFile({ render, outputPath: output }).pipe(
        Effect.flip,
      );

      expect(error).toBeInstanceOf(ExportFile.HtmlExportOutputExistsError);
      expect(yield* fileSystem.readFileString(output)).toBe("created during the render");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("#501/AC-4 leaves no file behind when the render fails", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-export-file-" });
      const output = path.join(directory, "report.pdf");

      const error = yield* ExportFile.renderToNewFile({
        render: Effect.fail("render failed" as const),
        outputPath: output,
      }).pipe(Effect.flip);

      expect(error).toBe("render failed");
      expect(yield* fileSystem.exists(output)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.skipIf(!symlinksSupported)("#501/AC-4 never follows a symlink at the output path", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-export-file-" });
      const target = path.join(directory, "target.txt");
      const dangling = path.join(directory, "dangling.txt");
      yield* fileSystem.writeFileString(target, "keep me");
      const toFile = path.join(directory, "to-file.pdf");
      const toNowhere = path.join(directory, "to-nowhere.pdf");
      yield* fileSystem.symlink(target, toFile);
      yield* fileSystem.symlink(dangling, toNowhere);

      for (const link of [toFile, toNowhere]) {
        const error = yield* ExportFile.createNewFile(link, BYTES).pipe(Effect.flip);
        expect(error).toBeInstanceOf(ExportFile.HtmlExportOutputExistsError);
      }

      expect(yield* fileSystem.readFileString(target)).toBe("keep me");
      expect(yield* fileSystem.exists(dangling)).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
