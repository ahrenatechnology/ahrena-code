// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous coordinates shared with the file importer.
import * as NodeCrypto from "node:crypto";
import type { OwnedMemoryLayer } from "@t3tools/contracts";

export function ownedMemoryScope(projectId: string): {
  readonly workspace: "ahrena";
  readonly project: string;
} {
  return { workspace: "ahrena", project: `p-${NodeCrypto.hash("sha256", projectId, "hex")}` };
}

export function learningPath(text: string): string {
  return `learnings/${NodeCrypto.hash("sha256", text, "hex")}.md`;
}

// Project scopes are always "p-<hash>", so "global" can never name one.
export function memoryLayerScope(
  layer: OwnedMemoryLayer,
  projectId: string,
): ReturnType<typeof ownedMemoryScope> {
  return layer === "global"
    ? { workspace: "ahrena", project: "global" }
    : ownedMemoryScope(projectId);
}

/** Takes one item from each layer in turn, so no layer crowds the other out of a capped list. */
export function interleave<A>(lists: ReadonlyArray<ReadonlyArray<A>>): A[] {
  const merged: A[] = [];
  for (let index = 0; lists.some((list) => index < list.length); index++)
    for (const list of lists) {
      const item = list[index];
      if (item !== undefined) merged.push(item);
    }
  return merged;
}
