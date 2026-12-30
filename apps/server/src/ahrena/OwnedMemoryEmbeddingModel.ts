// oxlint-disable effecttsgo/node-builtin-import -- Effect has no incremental digest.
import * as NodeCrypto from "node:crypto";
import type { OwnedMemoryEmbeddingModelStatus } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as Memory from "./OwnedMemory.ts";

export const EMBEDDING_MODEL = "all-MiniLM-L6-v2";
const REPOSITORY = `sentence-transformers/${EMBEDDING_MODEL}`;
export const EMBEDDING_MODEL_REVISION = "1110a243fdf4706b3f48f1d95db1a4f5529b4d41";

export interface EmbeddingModelFile {
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
}

// The digests ai-memory 3.7.3 pins for this model; its loader refuses any other bytes.
export const EMBEDDING_MODEL_FILES: ReadonlyArray<EmbeddingModelFile> = [
  {
    name: "model.safetensors",
    size: 90_868_376,
    sha256: "53aa51172d142c89d9012cce15ae4d6cc0ca6895895114379cacb4fab128d9db",
  },
  {
    name: "tokenizer.json",
    size: 466_247,
    sha256: "be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037",
  },
  {
    name: "config.json",
    size: 612,
    sha256: "953f9c0d463486b10a6871cc2fd59f223b2c70184f49815e7efbcab5d8908b41",
  },
];

class EmbeddingModelDownloadError extends Schema.TaggedError<EmbeddingModelDownloadError>()(
  "EmbeddingModelDownloadError",
  {
    file: Schema.String,
    reason: Schema.Literals(["status", "range", "size", "verification"]),
    status: Schema.optional(Schema.Number),
  },
) {}

const isDownloadError = Schema.is(EmbeddingModelDownloadError);

type Failure = NonNullable<OwnedMemoryEmbeddingModelStatus["failure"]>;

export class OwnedMemoryEmbeddingModel extends Context.Service<
  OwnedMemoryEmbeddingModel,
  {
    readonly status: Effect.Effect<OwnedMemoryEmbeddingModelStatus>;
    /** Downloads the missing files, or joins the install already running, and waits for it. */
    readonly install: Effect.Effect<OwnedMemoryEmbeddingModelStatus>;
    readonly cancel: Effect.Effect<OwnedMemoryEmbeddingModelStatus>;
    /** Refused while local embeddings are on, since the memory engine then needs the model. */
    readonly remove: Effect.Effect<OwnedMemoryEmbeddingModelStatus>;
  }
>()("ahrena-code/ahrena/OwnedMemoryEmbeddingModel") {}

const DOWNLOAD_ATTEMPTS = 3;

const make = Effect.fn("OwnedMemoryEmbeddingModel.make")(function* (
  files: ReadonlyArray<EmbeddingModelFile>,
) {
  const storage = yield* Memory.Storage;
  const runtime = yield* Memory.Runtime;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const directory = path.join(storage.directory, "models", EMBEDDING_MODEL);
  const size = files.reduce((total, file) => total + file.size, 0);
  const installed = runtime.installed?.(storage.directory) ?? Effect.succeed(false);

  type Transfer = {
    downloaded: number;
    verifying: boolean;
    fiber?: Fiber.Fiber<void>;
  };
  let transfer: Transfer | undefined;
  let failure: Failure | null = null;

  const status = Effect.gen(function* () {
    const current = transfer;
    if (current)
      return {
        model: EMBEDDING_MODEL,
        state: current.verifying ? "verifying" : "installing",
        size,
        downloaded: current.downloaded,
        failure: null,
      } as const;
    const ready = yield* installed;
    return {
      model: EMBEDDING_MODEL,
      state: ready ? "installed" : "missing",
      size,
      downloaded: ready ? size : 0,
      failure,
    } as const;
  });

  const fail = Effect.fn("OwnedMemoryEmbeddingModel.fail")(function* (
    reason: Failure["reason"],
    fields: Readonly<Record<string, string | number>> = {},
  ) {
    const correlationId = yield* random.uuidV4();
    failure = { reason, correlationId };
    if (reason === "cancelled" || reason === "in_use") return;
    yield* Effect.logWarning("Owned memory embedding model install failed", {
      operation: "OwnedMemoryEmbeddingModel.install",
      reason,
      correlationId,
      ...fields,
    });
  });

  const statFile = (file: string) => fs.stat(file).pipe(Effect.orElseSucceed(() => undefined));

  const matches = Effect.fn("OwnedMemoryEmbeddingModel.matches")(
    function* (file: EmbeddingModelFile, at: string) {
      const info = yield* statFile(at);
      if (info?.type !== "File" || Number(info.size) !== file.size) return false;
      const hash = NodeCrypto.createHash("sha256");
      yield* fs
        .stream(at)
        .pipe(Stream.runForEach((chunk) => Effect.sync(() => void hash.update(chunk))));
      return hash.digest("hex") === file.sha256;
    },
    Effect.orElseSucceed(() => false),
  );

  const fetchInto = Effect.fn("OwnedMemoryEmbeddingModel.fetch")(function* (
    file: EmbeddingModelFile,
    partial: string,
    offset: number,
    onProgress: (downloaded: number) => void,
  ) {
    const url = `https://huggingface.co/${REPOSITORY}/resolve/${EMBEDDING_MODEL_REVISION}/${file.name}`;
    const response = yield* http.execute(
      HttpClientRequest.get(url).pipe(
        offset > 0 ? HttpClientRequest.setHeader("Range", `bytes=${offset}-`) : (r) => r,
      ),
    );
    const resumed = offset > 0 && response.status === 206;
    if (!resumed && response.status !== 200)
      return yield* new EmbeddingModelDownloadError({
        file: file.name,
        reason: "status",
        status: response.status,
      });
    if (resumed) {
      const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers["content-range"] ?? "");
      if (
        !range ||
        Number(range[1]) !== offset ||
        Number(range[2]) !== file.size - 1 ||
        Number(range[3]) !== file.size
      )
        return yield* new EmbeddingModelDownloadError({ file: file.name, reason: "range" });
    }
    const start = resumed ? offset : 0;
    const contentLength = response.headers["content-length"];
    if (
      contentLength !== undefined &&
      Number.isFinite(Number(contentLength)) &&
      Number(contentLength) !== file.size - start
    )
      return yield* new EmbeddingModelDownloadError({ file: file.name, reason: "size" });
    let downloaded = start;
    onProgress(downloaded);
    yield* response.stream.pipe(
      Stream.tap((chunk) => {
        downloaded += chunk.byteLength;
        if (downloaded > file.size)
          return Effect.fail(new EmbeddingModelDownloadError({ file: file.name, reason: "size" }));
        onProgress(downloaded);
        return Effect.void;
      }),
      Stream.run(fs.sink(partial, { flag: resumed ? "a" : "w", mode: 0o600 })),
    );
    return downloaded;
  });

  // A fixed partial name lets a later install, or one after a restart, resume the bytes received.
  const fetchFile = Effect.fn("OwnedMemoryEmbeddingModel.fetchFile")(function* (
    file: EmbeddingModelFile,
    onProgress: (downloaded: number) => void,
  ) {
    const partial = path.join(directory, `${file.name}.part`);
    // Only attempts that receive nothing count against the budget.
    for (let failures = 0; ;) {
      const offset = Number((yield* statFile(partial))?.size ?? 0);
      if (offset === file.size) return;
      const downloaded = yield* fetchInto(file, partial, offset, onProgress).pipe(
        Effect.catchIf(
          (error) => error._tag !== "EmbeddingModelDownloadError",
          (error) => Effect.succeed(error),
        ),
      );
      if (downloaded === file.size) return;
      const received = Number((yield* statFile(partial))?.size ?? 0);
      failures = received > offset ? 0 : failures + 1;
      if (failures < DOWNLOAD_ATTEMPTS) continue;
      return yield* typeof downloaded === "number"
        ? new EmbeddingModelDownloadError({ file: file.name, reason: "size" })
        : downloaded;
    }
  });

  // Only this model's own folder is removed, never the memory data beside it.
  const removeDirectory = Effect.gen(function* () {
    const info = yield* fs.lstat(directory).pipe(Effect.orElseSucceed(() => undefined));
    if (info?.type === "Directory") yield* fs.remove(directory, { recursive: true });
    else if (info) yield* fs.remove(directory);
  });

  const download = Effect.fn("OwnedMemoryEmbeddingModel.download")(function* (current: {
    downloaded: number;
    verifying: boolean;
  }) {
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    let done = 0;
    const pending: EmbeddingModelFile[] = [];
    for (const file of files) {
      if (!(yield* matches(file, path.join(directory, file.name)))) {
        yield* fetchFile(file, (downloaded) => {
          current.downloaded = done + downloaded;
        });
        pending.push(file);
      }
      done += file.size;
      current.downloaded = done;
    }
    current.verifying = true;
    for (const file of pending) {
      if (!(yield* matches(file, path.join(directory, `${file.name}.part`)))) {
        yield* removeDirectory;
        return yield* new EmbeddingModelDownloadError({ file: file.name, reason: "verification" });
      }
    }
    // Every file is verified before any takes its final name, so a partial set is never installed.
    yield* Effect.forEach(
      pending,
      (file) =>
        fs.rename(path.join(directory, `${file.name}.part`), path.join(directory, file.name)),
      { discard: true },
    ).pipe(Effect.uninterruptible);
  });

  const settle = Effect.fn("OwnedMemoryEmbeddingModel.settle")(function* (
    exit: Exit.Exit<void, unknown>,
  ) {
    if (Exit.isSuccess(exit)) return;
    if (Cause.hasInterruptsOnly(exit.cause)) return yield* fail("cancelled");
    const error = Cause.squash(exit.cause);
    if (isDownloadError(error))
      return yield* fail(
        error.reason === "verification" ? "verification_failed" : "download_failed",
        {
          file: error.file,
          stage: error.reason,
          ...(error.status === undefined ? {} : { status: error.status }),
        },
      );
    const tag =
      typeof error === "object" && error !== null && "_tag" in error
        ? String(error._tag)
        : "defect";
    return yield* fail(tag === "HttpClientError" ? "download_failed" : "storage_unavailable", {
      category: tag,
    });
  });

  const stop = Effect.suspend(() =>
    transfer?.fiber ? Fiber.interrupt(transfer.fiber) : Effect.void,
  );

  // Publish the reservation before forking: the transfer can end before forkIn returns.
  const begin = lock.withPermits(1)(
    Effect.gen(function* () {
      if (transfer) return transfer.fiber;
      if (yield* installed) return undefined;
      failure = null;
      const entry: Transfer = { downloaded: 0, verifying: false };
      transfer = entry;
      entry.fiber = yield* download(entry).pipe(
        Effect.onExit((exit) =>
          settle(exit).pipe(
            Effect.andThen(
              Effect.sync(() => {
                if (transfer === entry) transfer = undefined;
              }),
            ),
          ),
        ),
        Effect.ignoreCause,
        Effect.forkIn(scope),
      );
      return entry.fiber;
    }).pipe(Effect.uninterruptible),
  );

  return OwnedMemoryEmbeddingModel.of({
    status,
    install: Effect.gen(function* () {
      const fiber = yield* begin;
      if (fiber) yield* Fiber.await(fiber);
      return yield* status;
    }).pipe(Effect.withSpan("OwnedMemoryEmbeddingModel.install")),
    cancel: stop.pipe(Effect.andThen(status), Effect.withSpan("OwnedMemoryEmbeddingModel.cancel")),
    remove: lock
      .withPermits(1)(
        Effect.gen(function* () {
          const preferences = storage.preferences
            ? yield* storage.preferences.load.pipe(Effect.orElseSucceed(() => undefined))
            : undefined;
          if (storage.preferences && !preferences) {
            yield* fail("storage_unavailable", { stage: "preferences" });
            return yield* status;
          }
          if (preferences?.localEmbeddings) {
            yield* fail("in_use");
            return yield* status;
          }
          yield* stop;
          const removed = yield* removeDirectory.pipe(Effect.isSuccess);
          if (removed) failure = null;
          else yield* fail("storage_unavailable", { stage: "remove" });
          return yield* status;
        }),
      )
      .pipe(Effect.withSpan("OwnedMemoryEmbeddingModel.remove")),
  });
});

export const layerWith = (files: ReadonlyArray<EmbeddingModelFile>) =>
  Layer.effect(OwnedMemoryEmbeddingModel, make(files));

export const layer = layerWith(EMBEDDING_MODEL_FILES);
