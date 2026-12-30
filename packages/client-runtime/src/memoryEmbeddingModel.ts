import type { OwnedMemoryEmbeddingModelStatus } from "@t3tools/contracts";

export type MemoryEmbeddingModelFailure = NonNullable<
  OwnedMemoryEmbeddingModelStatus["failure"]
>["reason"];

/** True while the environment downloads or checks the model, so a client polls for progress. */
export function memoryEmbeddingModelBusy(status: OwnedMemoryEmbeddingModelStatus): boolean {
  return status.state === "installing" || status.state === "verifying";
}

/** Stays below 100 until the install ends: the last byte arrives before verification. */
export function memoryEmbeddingModelPercent(status: OwnedMemoryEmbeddingModelStatus): number {
  if (status.size === 0) return 0;
  return Math.min(99, Math.floor((status.downloaded * 100) / status.size));
}
