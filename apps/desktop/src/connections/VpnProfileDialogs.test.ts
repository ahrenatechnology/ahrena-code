import * as NodeServices from "@effect/platform-node/NodeServices";
import { DESKTOP_VPN_MAX_PROFILE_BYTES } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as VpnProfileDialogs from "./VpnProfileDialogs.ts";

const fakeDialog = (options: {
  readonly paths?: readonly string[];
  readonly response?: number;
  readonly boxFails?: boolean;
  readonly boxes?: Electron.MessageBoxOptions[];
}) =>
  Layer.succeed(
    ElectronDialog.ElectronDialog,
    ElectronDialog.ElectronDialog.of({
      pickFolder: () => Effect.succeedNone,
      pickFiles: () => Effect.succeed(options.paths ?? []),
      showMessageBox: (box) => {
        options.boxes?.push(box);
        return options.boxFails === true
          ? Effect.die("no window")
          : Effect.succeed({ response: options.response ?? 0, checkboxChecked: false });
      },
      showMessageBoxSync: (box) => Effect.succeed(box.cancelId ?? 0),
      showErrorBox: () => Effect.void,
    }),
  );

const withFiles = (paths: (dir: string, path: Path.Path) => readonly string[]) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fileSystem.makeTempDirectoryScoped();
    return { dir, path, chosen: paths(dir, path) };
  });

describe("VpnProfileFiles", () => {
  it.effect("reads the chosen profile in the main process, with its file name", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { dir, path } = yield* withFiles(() => []);
      const file = path.join(dir, "atlas.ovpn");
      yield* fileSystem.writeFileString(file, "client\nremote a.example.test 1194\n");
      const picked = yield* Effect.gen(function* () {
        return yield* (yield* VpnProfileDialogs.VpnProfileFiles).pick;
      }).pipe(
        Effect.provide(
          VpnProfileDialogs.profileFilesLayer.pipe(
            Layer.provide(Layer.mergeAll(fakeDialog({ paths: [file] }), NodeServices.layer)),
          ),
        ),
      );
      assert.deepStrictEqual(Option.getOrNull(picked), {
        _tag: "Picked",
        fileName: "atlas.ovpn",
        content: "client\nremote a.example.test 1194\n",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("returns nothing when the person cancels the picker", () =>
    Effect.gen(function* () {
      const picked = yield* (yield* VpnProfileDialogs.VpnProfileFiles).pick;
      assert.isTrue(Option.isNone(picked));
    }).pipe(
      Effect.provide(
        VpnProfileDialogs.profileFilesLayer.pipe(
          Layer.provide(Layer.mergeAll(fakeDialog({ paths: [] }), NodeServices.layer)),
        ),
      ),
    ),
  );

  it.effect("does not read a file past the profile size limit, and reports a missing one", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { dir, path } = yield* withFiles(() => []);
      const big = path.join(dir, "big.ovpn");
      yield* fileSystem.writeFileString(big, "x".repeat(DESKTOP_VPN_MAX_PROFILE_BYTES + 1));
      const missing = path.join(dir, "missing.ovpn");
      const pickWith = (target: string) =>
        Effect.gen(function* () {
          return yield* (yield* VpnProfileDialogs.VpnProfileFiles).pick;
        }).pipe(
          Effect.provide(
            VpnProfileDialogs.profileFilesLayer.pipe(
              Layer.provide(Layer.mergeAll(fakeDialog({ paths: [target] }), NodeServices.layer)),
            ),
          ),
        );
      assert.deepStrictEqual(Option.getOrNull(yield* pickWith(big)), {
        _tag: "TooLarge",
        fileName: "big.ovpn",
      });
      assert.deepStrictEqual(Option.getOrNull(yield* pickWith(missing)), {
        _tag: "Unreadable",
        fileName: "missing.ovpn",
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("VpnConfirmations", () => {
  const input = { name: "atlas", hosts: ["a.example.test", "10.0.0.7"] };
  const run = (
    options: Parameters<typeof fakeDialog>[0],
    ask: (c: VpnProfileDialogs.VpnConfirmations["Service"]) => Effect.Effect<boolean>,
  ) =>
    Effect.gen(function* () {
      return yield* ask(yield* VpnProfileDialogs.VpnConfirmations);
    }).pipe(
      Effect.provide(VpnProfileDialogs.confirmationsLayer.pipe(Layer.provide(fakeDialog(options)))),
    );

  it("names every server host in both confirmations", () => {
    for (const kind of ["import", "first-connect"] as const) {
      const copy = VpnProfileDialogs.confirmationCopy(kind, input);
      assert.equal(copy.message, "atlas");
      assert.isTrue(copy.detail.includes("a.example.test"));
      assert.isTrue(copy.detail.includes("10.0.0.7"));
    }
  });

  it.effect("is a yes only when the person presses the confirm button", () =>
    Effect.gen(function* () {
      const boxes: Electron.MessageBoxOptions[] = [];
      assert.isTrue(yield* run({ response: 0, boxes }, (c) => c.importProfile(input)));
      assert.isFalse(yield* run({ response: 1 }, (c) => c.importProfile(input)));
      assert.isTrue(yield* run({ response: 0 }, (c) => c.firstConnect(input)));
      assert.isFalse(yield* run({ response: 1 }, (c) => c.firstConnect(input)));
      assert.equal(boxes[0]?.defaultId, 1);
      assert.equal(boxes[0]?.cancelId, 1);
    }),
  );

  it.effect("is a no when the box cannot be shown", () =>
    Effect.gen(function* () {
      assert.isFalse(yield* run({ boxFails: true }, (c) => c.firstConnect(input)));
    }),
  );
});
