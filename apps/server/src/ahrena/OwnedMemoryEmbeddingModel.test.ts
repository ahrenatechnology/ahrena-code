import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Digest from "effect/crypto/Digest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as ServerConfig from "../config.ts";
import * as Memory from "./OwnedMemory.ts";
import * as EmbeddingModel from "./OwnedMemoryEmbeddingModel.ts";
import type { OwnedMemoryPreferences } from "./OwnedMemoryPreferences.ts";
import { modelInstalled } from "./OwnedMemoryRuntime.ts";

const contents = {
  "model.safetensors": Uint8Array.from({ length: 48 }, (_, index) => (index * 7) % 256),
  "tokenizer.json": new TextEncoder().encode('{"version":"1.0"}'),
  "config.json": new TextEncoder().encode('{"hidden_size":384}'),
} as const;
type FileName = keyof typeof contents;
const TOTAL = Object.values(contents).reduce((sum, bytes) => sum + bytes.length, 0);
const SPLIT = 16;
const preferences: OwnedMemoryPreferences = {
  localEmbeddings: false,
  semanticDedup: false,
  coldCompression: true,
  observationRetentionDays: null,
  maintenance: "daily",
};

const harness = Effect.gen(function* () {
  const digest = yield* Digest.Digest;
  const files = [];
  for (const name of Object.keys(contents) as FileName[]) {
    const bytes = contents[name];
    files.push({
      name,
      size: bytes.length,
      sha256: Hex.encode(yield* digest.digest(Digest.sha256, bytes).pipe(Effect.orDie)),
    });
  }
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const memoryDirectory = path.join(config.stateDir, "owned-memory");
  const modelDirectory = path.join(memoryDirectory, "models", "all-MiniLM-L6-v2");
  yield* fs.makeDirectory(memoryDirectory, { recursive: true });
  const requests: HttpClientRequest.HttpClientRequest[] = [];
  const served: {
    current: (
      name: FileName,
      from: number,
    ) => Stream.Stream<Uint8Array, HttpClientError.HttpClientError>;
  } = {
    current: (name, from) => Stream.succeed(contents[name].subarray(from)),
  };
  const statusFor: { current: (name: FileName) => number } = { current: () => 200 };
  const client = HttpClient.make((request) =>
    Effect.sync(() => {
      requests.push(request);
      const name = request.url.split("/").at(-1) as FileName;
      const bytes = contents[name];
      const from = Number(/^bytes=(\d+)-$/.exec(request.headers["range"] ?? "")?.[1] ?? 0);
      const status = statusFor.current(name);
      const resumed = status === 200 && from > 0;
      return Object.defineProperty(
        HttpClientResponse.fromWeb(
          request,
          new Response(null, {
            status: resumed ? 206 : status,
            headers: resumed
              ? {
                  "content-range": `bytes ${from}-${bytes.length - 1}/${bytes.length}`,
                  "content-length": String(bytes.length - from),
                }
              : { "content-length": String(bytes.length) },
          }),
        ),
        "stream",
        { value: served.current(name, from) },
      );
    }),
  );
  const saved = { current: preferences };
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const installed = () => modelInstalled(memoryDirectory).pipe(Effect.provideContext(services));
  const storage = Memory.Storage.of({
    directory: memoryDirectory,
    load: Effect.succeed("protected"),
    save: () => Effect.void,
    preferences: {
      load: Effect.sync(() => saved.current),
      save: (value) => Effect.sync(() => ((saved.current = value), preferences)),
    },
  });
  const runtime = Memory.Runtime.of({
    installed: (directory) => modelInstalled(directory).pipe(Effect.provideContext(services)),
    start: () => {
      throw new Error("The model service never starts the memory engine.");
    },
  });
  // Built in the test's scope, which an install's transfer outlives its caller in.
  const built = yield* Layer.build(
    EmbeddingModel.layerWith(files).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(HttpClient.HttpClient, client),
          Layer.succeed(Memory.Storage, storage),
          Layer.succeed(Memory.Runtime, runtime),
        ),
      ),
    ),
  );
  const service = Context.get(built, EmbeddingModel.OwnedMemoryEmbeddingModel);
  return {
    service,
    fs,
    path,
    memoryDirectory,
    modelDirectory,
    requests,
    served,
    statusFor,
    saved,
    installed,
  };
});

const dependencies = ServerConfig.layerTest("/tmp", { prefix: "owned-memory-embedding-" }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** A transfer of the model file that stops after its first bytes until `release` completes. */
const holdModelFile = (
  h: Effect.Success<typeof harness>,
  reached: Deferred.Deferred<void>,
  release: Deferred.Deferred<void>,
) => {
  h.served.current = (name, from) =>
    name === "model.safetensors" && from === 0
      ? Stream.concat(
          Stream.succeed(contents[name].subarray(0, SPLIT)),
          Stream.fromEffect(
            Deferred.succeed(reached, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(contents[name].subarray(SPLIT)),
            ),
          ),
        )
      : Stream.succeed(contents[name].subarray(from));
};

it.effect(
  "#1097/AC-1 installs the three pinned files into the model folder only, with size and progress",
  () =>
    Effect.gen(function* () {
      const h = yield* harness;
      expect(yield* h.service.status).toEqual({
        model: "all-MiniLM-L6-v2",
        state: "missing",
        size: TOTAL,
        downloaded: 0,
        failure: null,
      });
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      holdModelFile(h, reached, release);
      const install = yield* Effect.forkChild(h.service.install);
      yield* Deferred.await(reached);
      expect(yield* h.service.status).toMatchObject({ state: "installing", downloaded: SPLIT });
      yield* Deferred.succeed(release, undefined);
      expect(yield* Fiber.join(install)).toEqual({
        model: "all-MiniLM-L6-v2",
        state: "installed",
        size: TOTAL,
        downloaded: TOTAL,
        failure: null,
      });
      expect(yield* h.installed()).toBe(true);
      expect((yield* h.fs.readDirectory(h.modelDirectory)).sort()).toEqual([
        "config.json",
        "model.safetensors",
        "tokenizer.json",
      ]);
      expect((yield* h.fs.readDirectory(h.memoryDirectory)).sort()).toEqual(["models"]);
      for (const name of Object.keys(contents) as FileName[])
        expect([...(yield* h.fs.readFile(h.path.join(h.modelDirectory, name)))]).toEqual([
          ...contents[name],
        ]);
      expect(h.requests.map((request) => request.url)).toEqual(
        (Object.keys(contents) as FileName[]).map(
          (name) =>
            `https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/${EmbeddingModel.EMBEDDING_MODEL_REVISION}/${name}`,
        ),
      );
      const before = h.requests.length;
      expect((yield* h.service.install).state).toBe("installed");
      expect(h.requests).toHaveLength(before);
    }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it("#1097/AC-2 pins the files and SHA-256 values ai-memory 3.7.3 verifies", () => {
  expect(EmbeddingModel.EMBEDDING_MODEL_FILES).toEqual([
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
  ]);
});

it.effect("#1097/AC-2 fails a file whose digest does not match and leaves no file behind", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    h.served.current = (name, from) =>
      name === "tokenizer.json"
        ? Stream.succeed(new TextEncoder().encode('{"version":"9.9"}').subarray(from))
        : Stream.succeed(contents[name].subarray(from));
    const status = yield* h.service.install;
    expect(status).toMatchObject({
      state: "missing",
      downloaded: 0,
      failure: { reason: "verification_failed" },
    });
    expect(yield* h.installed()).toBe(false);
    const left = yield* h.fs
      .readDirectory(h.modelDirectory)
      .pipe(Effect.orElseSucceed(() => [] as string[]));
    expect(left).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.effect("#1097/AC-3 a cancelled install stays uninstalled and says it was cancelled", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    const reached = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    holdModelFile(h, reached, release);
    const install = yield* Effect.forkChild(h.service.install);
    yield* Deferred.await(reached);
    const cancelled = yield* h.service.cancel;
    expect(cancelled).toMatchObject({ state: "missing", failure: { reason: "cancelled" } });
    expect(yield* Fiber.join(install)).toEqual(cancelled);
    expect(yield* h.installed()).toBe(false);

    h.served.current = (name, from) => Stream.succeed(contents[name].subarray(from));
    expect((yield* h.service.install).state).toBe("installed");
    expect(h.requests.at(1)?.headers["range"]).toBe(`bytes=${SPLIT}-`);
  }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.effect(
  "#1097/AC-3 a failed download stays uninstalled and gives clients a reason, not the server's reply",
  () =>
    Effect.gen(function* () {
      const h = yield* harness;
      h.statusFor.current = (name) => (name === "config.json" ? 503 : 200);
      h.served.current = (name, from) =>
        name === "config.json"
          ? Stream.succeed(new TextEncoder().encode("upstream cache-node-7 overloaded"))
          : Stream.succeed(contents[name].subarray(from));
      const status = yield* h.service.install;
      expect(status).toMatchObject({ state: "missing", failure: { reason: "download_failed" } });
      expect(Object.keys(status.failure ?? {}).sort()).toEqual(["correlationId", "reason"]);
      expect(JSON.stringify(status)).not.toMatch(/cache-node|overloaded|503/);
      expect(yield* h.installed()).toBe(false);
      expect(yield* h.service.status).toEqual(status);
    }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.effect("#1097/AC-3 a transport failure surfaces no dependency error text", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    h.served.current = (name, from) =>
      name === "config.json"
        ? Stream.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request: HttpClientRequest.get("https://huggingface.co/"),
                cause: new Error("connect ECONNREFUSED 10.1.2.3:443"),
              }),
            }),
          )
        : Stream.succeed(contents[name].subarray(from));
    const status = yield* h.service.install;
    expect(status).toMatchObject({ state: "missing", failure: { reason: "download_failed" } });
    expect(JSON.stringify(status)).not.toMatch(/ECONNREFUSED|10\.1\.2\.3/);
  }).pipe(Effect.scoped, Effect.provide(dependencies)),
);

it.effect("#1097/AC-4 removes the model and leaves the memory data untouched", () =>
  Effect.gen(function* () {
    const h = yield* harness;
    const data = h.path.join(h.memoryDirectory, "ai-memory.db");
    yield* h.fs.writeFileString(data, "notes");
    expect((yield* h.service.install).state).toBe("installed");

    h.saved.current = { ...preferences, localEmbeddings: true };
    expect(yield* h.service.remove).toMatchObject({
      state: "installed",
      failure: { reason: "in_use" },
    });
    expect(yield* h.installed()).toBe(true);

    h.saved.current = preferences;
    expect(yield* h.service.remove).toEqual({
      model: "all-MiniLM-L6-v2",
      state: "missing",
      size: TOTAL,
      downloaded: 0,
      failure: null,
    });
    expect(yield* h.installed()).toBe(false);
    expect(yield* h.fs.exists(h.modelDirectory)).toBe(false);
    expect(yield* h.fs.readFileString(data)).toBe("notes");
  }).pipe(Effect.scoped, Effect.provide(dependencies)),
);
