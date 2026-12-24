import * as Schema from "effect/Schema";
import {
  resolveBinary as resolve,
  ManifestSchema,
  type Manifest,
} from "@t3tools/shared/ownedMemoryBinary";
import shipped from "../../resources/owned-memory-manifest.json" with { type: "json" };

declare const __AHRENA_MEMORY_MANIFEST__: string;

// A single encoded value survives minification and can be verified in the SEA assets.
const bundled =
  typeof __AHRENA_MEMORY_MANIFEST__ === "string"
    ? Schema.decodeSync(Schema.fromJsonString(ManifestSchema))(atob(__AHRENA_MEMORY_MANIFEST__))
    : Schema.decodeUnknownSync(ManifestSchema)(shipped);

export function resolveBinary(
  input: Parameters<typeof resolve>[0],
  manifest: Manifest = bundled,
): ReturnType<typeof resolve> {
  return resolve(input, manifest);
}
