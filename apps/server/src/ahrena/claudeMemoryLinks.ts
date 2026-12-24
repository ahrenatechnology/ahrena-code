// oxlint-disable effecttsgo/node-builtin-import -- Normalize local note paths using the host platform.
import * as NodePath from "node:path";

import { parseMarkdownWithMath } from "@t3tools/shared/markdownMath";

const MAX_NOTES = 128;
type Root = ReturnType<typeof parseMarkdownWithMath>;

function notePath(target: string): string | undefined {
  let name: string;
  try {
    name = decodeURIComponent(target.split("#", 1)[0] ?? "");
  } catch {
    return undefined;
  }
  if (!/\.md$/i.test(name) || /[\\:?\p{Cc}]/u.test(name) || name.startsWith("/")) return undefined;
  if (name.split("/").includes("..")) return undefined;
  const normalized = NodePath.normalize(name);
  return normalized === "MEMORY.md" ? undefined : normalized;
}

type MarkdownNode = Root | Root["children"][number];
type NoteLink = Extract<MarkdownNode, { type: "link" | "linkReference" }>;

function indexLinks(root: Root, lines: string[]) {
  const definitions = new Map<string, string>();
  const links: NoteLink[] = [];
  const stack: { node: MarkdownNode; inList: boolean }[] = [{ node: root, inList: false }];
  while (stack.length) {
    const { node, inList } = stack.pop()!;
    if (node.type === "definition") {
      if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
    } else if (node.type === "link" || node.type === "linkReference") {
      const start = node.position?.start;
      if (!start) continue;
      // Markdown allows indented paragraph continuations. Outside lists these are examples.
      if (!inList && /^(?: {4}| {0,3}\t)/.test(lines[start.line - 1] ?? "")) continue;
      links.push(node);
    } else if ("children" in node) {
      for (let i = node.children.length - 1; i >= 0; i--) {
        stack.push({ node: node.children[i]!, inList: inList || node.type === "listItem" });
      }
    }
  }
  return { definitions, links };
}

export function linkedNotes(index: string, onLimit?: () => void): Set<string> {
  const { definitions, links } = indexLinks(parseMarkdownWithMath(index), index.split(/\r\n?|\n/));
  const notes = new Set<string>();
  for (const link of links) {
    const target = link.type === "link" ? link.url : definitions.get(link.identifier);
    if (!target) continue;
    const path = notePath(target);
    if (!path || notes.has(path)) continue;
    if (notes.size === MAX_NOTES) {
      onLimit?.();
      break;
    }
    notes.add(path);
  }
  return notes;
}
