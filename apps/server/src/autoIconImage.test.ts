import { AUTO_ICON_MAX_BYTES } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { autoIconPrompt, checkIconUpload } from "./autoIconImage.ts";

const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

describe("Auto icon image", () => {
  it("#1193/AC-5 knows an image by its signature, not by what it claims to be", () => {
    expect(checkIconUpload(Uint8Array.from([0xff, 0xd8, 0xff, 0xdb]))).toEqual({
      _tag: "Accepted",
      mimeType: "image/jpeg",
    });
    expect(
      checkIconUpload(Uint8Array.from([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")])),
    ).toEqual({ _tag: "Accepted", mimeType: "image/webp" });
    expect(
      checkIconUpload(Uint8Array.from([...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WAVE")])),
    ).toEqual({ _tag: "Rejected", reason: "invalid-type" });
    expect(checkIconUpload(new TextEncoder().encode("<svg/>"))).toEqual({
      _tag: "Rejected",
      reason: "invalid-type",
    });
    expect(checkIconUpload(new Uint8Array(AUTO_ICON_MAX_BYTES + 1))).toEqual({
      _tag: "Rejected",
      reason: "too-large",
    });
  });

  it("#1193/AC-3 prompts from the display name and adds a description only when given", () => {
    expect(autoIconPrompt("Ari")).toContain('named "Ari"');
    expect(autoIconPrompt("Ari", "   ")).not.toContain("Style and subject");
    expect(autoIconPrompt("Ari", " a calm owl ")).toContain("Style and subject: a calm owl");
  });
});
