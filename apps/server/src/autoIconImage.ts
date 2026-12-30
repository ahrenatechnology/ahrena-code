import { AUTO_ICON_MAX_BYTES, type AutoIconMimeType } from "@t3tools/contracts";

const startsWith = (bytes: Uint8Array, prefix: ReadonlyArray<number>, offset = 0): boolean =>
  prefix.every((byte, index) => bytes[offset + index] === byte);

const ascii = (text: string): ReadonlyArray<number> => [...text].map((char) => char.charCodeAt(0));

/** The icon type the bytes really are, from their signature; the declared type is not trusted. */
export function sniffIconImage(bytes: Uint8Array): AutoIconMimeType | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) return "image/webp";
  return null;
}

export type IconUploadCheck =
  | { readonly _tag: "Accepted"; readonly mimeType: AutoIconMimeType }
  | { readonly _tag: "Rejected"; readonly reason: "invalid-type" | "too-large" };

export function checkIconUpload(bytes: Uint8Array): IconUploadCheck {
  if (bytes.byteLength > AUTO_ICON_MAX_BYTES) return { _tag: "Rejected", reason: "too-large" };
  const mimeType = sniffIconImage(bytes);
  return mimeType === null
    ? { _tag: "Rejected", reason: "invalid-type" }
    : { _tag: "Accepted", mimeType };
}

export const AUTO_ICON_EXTENSIONS: Readonly<Record<AutoIconMimeType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

/** The prompt sent to the image model: the Auto's name and the person's optional description. */
export function autoIconPrompt(displayName: string, description?: string): string {
  const detail = description?.trim();
  return [
    `A square app avatar icon for an AI coding assistant named "${displayName}".`,
    "Simple, centred, flat illustration that reads clearly at 32 pixels, with no text or lettering.",
    ...(detail ? [`Style and subject: ${detail}`] : []),
  ].join(" ");
}
