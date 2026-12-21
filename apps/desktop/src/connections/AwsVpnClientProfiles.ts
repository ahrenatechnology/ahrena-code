import { DESKTOP_VPN_MAX_PROFILE_BYTES, DESKTOP_VPN_MAX_PROFILES } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

/** One profile AWS VPN Client lists, read but not yet checked: the checks are the import's. */
export type AwsVpnClientCandidate =
  | {
      readonly _tag: "Found";
      readonly name: string;
      readonly content: Redacted.Redacted<string>;
      /** The client's own index marks the profile as SAML sign-in. */
      readonly federatedAuth: boolean;
    }
  | { readonly _tag: "TooLarge"; readonly name: string }
  | { readonly _tag: "Unreadable"; readonly name: string };

/** The profiles AWS VPN Client keeps on this machine. Read only: nothing here writes to its files. */
export class AwsVpnClientProfiles extends Context.Service<
  AwsVpnClientProfiles,
  { readonly detect: Effect.Effect<ReadonlyArray<AwsVpnClientCandidate>> }
>()("@t3tools/desktop/connections/AwsVpnClientProfiles") {}

// The index lists a few profiles; a file far beyond that is not one of the client's.
const MAX_INDEX_BYTES = 256 * 1024;
// The client's own name for the SAML sign-in kind in its index.
const SAML_AUTH_TYPE = 1;

const IndexEntry = Schema.Struct({
  ProfileName: Schema.String,
  OvpnConfigFilePath: Schema.String,
  FederatedAuthType: Schema.optionalKey(Schema.Unknown),
});
type IndexEntry = typeof IndexEntry.Type;
const decodeIndex = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ ConnectionProfiles: Schema.Array(IndexEntry) })),
);

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const clientDirectory = path.join(home, ".config", "AWSVPNClient");

  // A path stat turns away a pipe or device before open, which would block on a pipe with no writer. Then
  // one open, and every check and the read go through that handle, so the file cannot change between
  // them. The read stops one byte past the cap, whatever the file grows to after the stat.
  const readBounded = (file: string, cap: number) =>
    Effect.scoped(
      Effect.gen(function* () {
        const before = yield* fileSystem.stat(file);
        if (before.type !== "File") return { _tag: "NotFile" } as const;
        const handle = yield* fileSystem.open(file, { flag: "r" });
        const info = yield* handle.stat;
        if (info.type !== "File") return { _tag: "NotFile" } as const;
        if (Number(info.size) > cap) return { _tag: "TooLarge" } as const;
        const chunks: Array<Uint8Array> = [];
        let total = 0;
        while (total <= cap) {
          const chunk = yield* handle.readAlloc(cap + 1 - total);
          if (Option.isNone(chunk) || chunk.value.length === 0) break;
          chunks.push(chunk.value);
          total += chunk.value.length;
        }
        if (total > cap) return { _tag: "TooLarge" } as const;
        const text = new TextDecoder("utf-8").decode(Buffer.concat(chunks));
        return { _tag: "Read", text } as const;
      }),
    );

  // A missing, oversized or malformed index is "nothing detected"; the log line carries no path or content.
  const readIndex = Effect.gen(function* () {
    const file = path.join(clientDirectory, "ConnectionProfiles");
    const read = yield* readBounded(file, MAX_INDEX_BYTES);
    if (read._tag !== "Read") return [];
    const index = yield* decodeIndex(read.text);
    return index.ConnectionProfiles.slice(0, DESKTOP_VPN_MAX_PROFILES);
  }).pipe(
    Effect.catchCause(() =>
      Effect.logDebug("AWS VPN Client has no readable profile index.").pipe(
        Effect.as<ReadonlyArray<IndexEntry>>([]),
      ),
    ),
  );

  // Only a regular file that, once symlinks are resolved, sits inside OpenVpnConfigs is read.
  const readCandidate = Effect.fn("AwsVpnClientProfiles.readCandidate")(
    function* (configs: string, entry: IndexEntry) {
      const name = entry.ProfileName;
      const resolved = yield* fileSystem.realPath(
        path.resolve(clientDirectory, entry.OvpnConfigFilePath),
      );
      if (!resolved.startsWith(configs + path.sep)) return { _tag: "Unreadable", name } as const;
      const read = yield* readBounded(resolved, DESKTOP_VPN_MAX_PROFILE_BYTES);
      if (read._tag === "NotFile") return { _tag: "Unreadable", name } as const;
      if (read._tag === "TooLarge") return { _tag: "TooLarge", name } as const;
      const federatedAuth = entry.FederatedAuthType === SAML_AUTH_TYPE;
      return { _tag: "Found", name, content: Redacted.make(read.text), federatedAuth } as const;
    },
    (effect, _configs, entry) =>
      effect.pipe(
        Effect.catchCause(() =>
          Effect.succeed<AwsVpnClientCandidate>({ _tag: "Unreadable", name: entry.ProfileName }),
        ),
      ),
  );

  const detect = Effect.gen(function* () {
    const entries = yield* readIndex;
    if (entries.length === 0) return [];
    const configs = yield* fileSystem
      .realPath(path.join(clientDirectory, "OpenVpnConfigs"))
      .pipe(Effect.option);
    if (configs._tag === "None") return [];
    return yield* Effect.forEach(entries, (entry) => readCandidate(configs.value, entry));
  }).pipe(Effect.withSpan("desktop.awsVpnClientProfiles.detect"));

  return AwsVpnClientProfiles.of({ detect });
});

export const layer = Layer.effect(AwsVpnClientProfiles, make);
