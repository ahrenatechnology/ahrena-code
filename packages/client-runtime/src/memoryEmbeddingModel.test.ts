import { describe, expect, it } from "vite-plus/test";
import { memoryEmbeddingModelBusy, memoryEmbeddingModelPercent } from "./memoryEmbeddingModel.ts";

const status = (
  state: "missing" | "installing" | "verifying" | "installed",
  downloaded: number,
  size = 1000,
) => ({ model: "all-MiniLM-L6-v2", state, size, downloaded, failure: null }) as const;

describe("memoryEmbeddingModel", () => {
  it("#1098/AC-1 polls only while the environment downloads or verifies the model", () => {
    expect(memoryEmbeddingModelBusy(status("missing", 0))).toBe(false);
    expect(memoryEmbeddingModelBusy(status("installing", 10))).toBe(true);
    expect(memoryEmbeddingModelBusy(status("verifying", 1000))).toBe(true);
    expect(memoryEmbeddingModelBusy(status("installed", 1000))).toBe(false);
  });

  it("#1098/AC-1 reports progress below 100 until the install ends", () => {
    expect(memoryEmbeddingModelPercent(status("installing", 455))).toBe(45);
    expect(memoryEmbeddingModelPercent(status("verifying", 1000))).toBe(99);
    expect(memoryEmbeddingModelPercent(status("installing", 0, 0))).toBe(0);
  });
});
