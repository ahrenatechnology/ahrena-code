import { DESKTOP_VPN_MAX_PROFILE_BYTES } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { msg } from "gt-i18n";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import { m } from "../i18n/messages.ts";

/** What the person's file choice came to. The text is read here, in the main process, and nowhere else. */
export type VpnPickedFile =
  | { readonly _tag: "Picked"; readonly fileName: string; readonly content: string }
  | { readonly _tag: "TooLarge"; readonly fileName: string }
  | { readonly _tag: "Unreadable"; readonly fileName: string };

/** Opens the file picker and reads the profile the person chose. The renderer never supplies a file. */
export class VpnProfileFiles extends Context.Service<
  VpnProfileFiles,
  { readonly pick: Effect.Effect<Option.Option<VpnPickedFile>> }
>()("@t3tools/desktop/connections/VpnProfileDialogs/VpnProfileFiles") {}

export interface VpnConfirmationInput {
  readonly name: string;
  /** The `remote` hosts of the profile, as the profile names them. */
  readonly hosts: ReadonlyArray<string>;
}

/** Native confirmations that name the servers a profile connects to. Anything but a yes is a no. */
export class VpnConfirmations extends Context.Service<
  VpnConfirmations,
  {
    readonly importProfile: (input: VpnConfirmationInput) => Effect.Effect<boolean>;
    readonly firstConnect: (input: VpnConfirmationInput) => Effect.Effect<boolean>;
  }
>()("@t3tools/desktop/connections/VpnProfileDialogs/VpnConfirmations") {}

export interface ConfirmationCopy {
  readonly title: string;
  readonly message: string;
  readonly detail: string;
  readonly confirm: string;
  readonly cancel: string;
}

const hostList = (hosts: ReadonlyArray<string>) => hosts.map((host) => `- ${host}`).join("\n");

export function confirmationCopy(
  kind: "import" | "first-connect",
  input: VpnConfirmationInput,
): ConfirmationCopy {
  const hosts = hostList(input.hosts);
  if (kind === "import") {
    return {
      title: m(msg("Import VPN profile")),
      message: input.name,
      detail: `${m(msg("This profile connects to these servers:"))}\n${hosts}\n\n${m(msg("Import it only if you trust where the file came from."))}`,
      confirm: m(msg("Import")),
      cancel: m(msg("Cancel")),
    };
  }
  return {
    title: m(msg("Connect to a VPN for the first time")),
    message: input.name,
    detail: `${m(msg("This is the first connection with this profile. It connects to these servers:"))}\n${hosts}\n\n${m(msg("Connect only if you trust these servers."))}`,
    confirm: m(msg("Connect")),
    cancel: m(msg("Cancel")),
  };
}

export const profileFilesLayer = Layer.effect(
  VpnProfileFiles,
  Effect.gen(function* () {
    const dialog = yield* ElectronDialog.ElectronDialog;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const pick = Effect.gen(function* () {
      const paths = yield* dialog
        .pickFiles({
          owner: Option.none(),
          defaultPath: Option.none(),
          filters: [{ name: "OpenVPN", extensions: ["ovpn"] }],
          multiple: false,
        })
        .pipe(
          Effect.tapCause(() => Effect.logWarning("The VPN profile picker failed.")),
          Effect.orElseSucceed((): readonly string[] => []),
        );
      const target = paths[0];
      if (target === undefined) return Option.none<VpnPickedFile>();
      const fileName = path.basename(target);
      const info = yield* fileSystem.stat(target).pipe(Effect.result);
      if (info._tag === "Failure")
        return Option.some<VpnPickedFile>({ _tag: "Unreadable", fileName });
      if (Number(info.success.size) > DESKTOP_VPN_MAX_PROFILE_BYTES) {
        return Option.some<VpnPickedFile>({ _tag: "TooLarge", fileName });
      }
      const content = yield* fileSystem.readFileString(target).pipe(Effect.result);
      return Option.some<VpnPickedFile>(
        content._tag === "Failure"
          ? { _tag: "Unreadable", fileName }
          : { _tag: "Picked", fileName, content: content.success },
      );
    });
    return VpnProfileFiles.of({ pick });
  }),
);

export const confirmationsLayer = Layer.effect(
  VpnConfirmations,
  Effect.gen(function* () {
    const dialog = yield* ElectronDialog.ElectronDialog;
    const ask = (kind: "import" | "first-connect", input: VpnConfirmationInput) => {
      const copy = confirmationCopy(kind, input);
      return dialog
        .showMessageBox({
          type: "question",
          title: copy.title,
          message: copy.message,
          detail: copy.detail,
          buttons: [copy.confirm, copy.cancel],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        })
        .pipe(
          Effect.map((result) => result.response === 0),
          Effect.catchCause(() =>
            Effect.logWarning("A VPN confirmation dialog failed.", { kind }).pipe(Effect.as(false)),
          ),
        );
    };
    return VpnConfirmations.of({
      importProfile: Effect.fn("VpnConfirmations.importProfile")(function* (input) {
        return yield* ask("import", input);
      }),
      firstConnect: Effect.fn("VpnConfirmations.firstConnect")(function* (input) {
        return yield* ask("first-connect", input);
      }),
    });
  }),
);
