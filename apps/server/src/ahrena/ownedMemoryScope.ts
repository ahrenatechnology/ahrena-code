// oxlint-disable-next-line effecttsgo/node-builtin-import -- Synchronous coordinates shared with the file importer.
import * as NodeCrypto from "node:crypto";

export function ownedMemoryScope(projectId: string): {
  readonly workspace: "ahrena";
  readonly project: string;
} {
  return { workspace: "ahrena", project: `p-${NodeCrypto.hash("sha256", projectId, "hex")}` };
}

export function learningPath(text: string): string {
  return `learnings/${NodeCrypto.hash("sha256", text, "hex")}.md`;
}
