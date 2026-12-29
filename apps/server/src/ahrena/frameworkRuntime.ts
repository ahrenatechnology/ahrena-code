import { autoInstructions } from "./autoInstructions.ts";
import { AUTO_SKILL_NAMES, autoSkill } from "./autoSkills.ts";
// oxlint-disable effecttsgo/node-builtin-import -- Node-only immutable archive installer; callers own the Effect lifecycle.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import {
  FRAMEWORK_AGENTS,
  AHRENA_AUTO_ID,
  type AutoPersona,
  FRAMEWORK_REVISION,
  type FrameworkAgentSelection,
} from "@t3tools/contracts";
import { FRAMEWORK_BUNDLE, FRAMEWORK_BUNDLE_SHA256 } from "./frameworkBundle.ts";

const installations = new Map<string, Promise<string>>();
/** The one folder every provider installs the bundled framework snapshot in: `<stateDir>/ahrena`. */
export function frameworkStateDirectory(config: { readonly stateDir: string }): string {
  return NodePath.join(config.stateDir, "ahrena");
}
/** The base and state folders above an attachments folder, as `deriveServerPaths` lays them out. */
export function serverDirectoriesOfAttachments(attachmentsDir: string): {
  readonly baseDir: string;
  readonly stateDir: string;
} {
  const stateDir = NodePath.dirname(attachmentsDir);
  return { baseDir: NodePath.dirname(stateDir), stateDir };
}
/**
 * Best effort: removes the snapshots Codex installed at `<baseDir>/ahrena/framework` before every
 * provider shared one folder. Only real folders holding `.bundle-sha256` go; symlinks are never followed.
 */
async function removeLegacySnapshots(baseDirectory: string, stateDirectory: string): Promise<void> {
  const legacy = NodePath.join(baseDirectory, "ahrena");
  if (NodePath.resolve(legacy) === NodePath.resolve(stateDirectory)) return;
  const framework = NodePath.join(legacy, "framework");
  try {
    const [legacyStat, frameworkStat] = [
      await NodeFSP.lstat(legacy),
      await NodeFSP.lstat(framework),
    ];
    if (!legacyStat.isDirectory() || !frameworkStat.isDirectory()) return;
    for (const entry of await NodeFSP.readdir(framework, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const snapshot = NodePath.join(framework, entry.name);
      const marker = await NodeFSP.lstat(NodePath.join(snapshot, ".bundle-sha256")).catch(
        () => undefined,
      );
      if (marker?.isFile()) await NodeFSP.rm(snapshot, { recursive: true, force: true });
    }
    await NodeFSP.rmdir(framework).catch(() => undefined);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") return;
    // oxlint-disable-next-line effecttsgo/global-console -- Promise-only installer; no Effect logger is in scope.
    console.warn("Ahrena framework: old snapshot cleanup failed", { code: code ?? "unknown" });
  }
}
export function unpack(): Record<string, string> {
  const raw = NodeZlib.gunzipSync(Buffer.from(FRAMEWORK_BUNDLE, "base64"));
  if (NodeCrypto.createHash("sha256").update(raw).digest("hex") !== FRAMEWORK_BUNDLE_SHA256)
    throw new Error("Framework bundle integrity check failed");
  return JSON.parse(raw.toString("utf8"));
}
/**
 * Rewrites each relative Markdown link target in framework text inlined from `path` to
 * `<root>/<resolved bundle path>`, so a prompt holds no link without a base. Anchors are kept;
 * absolute URLs, `mailto:`, absolute paths and in-page `#` links are left alone.
 */
export function resolveFrameworkLinks(
  text: string,
  path: string,
  root: string,
  files: Record<string, string> = unpack(),
): string {
  return text.replace(/\]\(([^)\s]+)/g, (link, target: string) => {
    if (/^(?:[a-z][a-z0-9+.-]*:|[/#$])/i.test(target)) return link;
    const [file = "", anchor] = target.split(/(?=#)/);
    const resolved = NodePath.posix.join(NodePath.posix.dirname(path), file);
    if (!(resolved in files))
      throw new Error(`Framework link ${target} in ${path} is not in the bundle`);
    return `](${root}/${resolved}${anchor ?? ""}`;
  });
}
export function frameworkPersonFacingText(
  root: string,
  files: Record<string, string> = unpack(),
): string {
  const path = "foundation/rules/person-facing-text.md";
  const source = files[path];
  if (!source) throw new Error("Canonical framework communication rule is missing");
  return resolveFrameworkLinks(
    source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, ""),
    path,
    root,
    files,
  );
}
async function install(parent: string): Promise<string> {
  const skills = AUTO_SKILL_NAMES.map(
    (name) => [`auto/skills/${name}.md`, autoSkill(name) + "\n"] as const,
  );
  // Auto's skills ship with the server, not the bundle, so they name the folder too.
  const skillsSha = NodeCrypto.createHash("sha256").update(JSON.stringify(skills)).digest("hex");
  const root = NodePath.join(
    parent,
    "framework",
    `${FRAMEWORK_REVISION}-${FRAMEWORK_BUNDLE_SHA256.slice(0, 12)}-${skillsSha.slice(0, 12)}`,
  );
  try {
    if (
      (await NodeFSP.readFile(NodePath.join(root, ".bundle-sha256"), "utf8")) ===
      FRAMEWORK_BUNDLE_SHA256
    )
      return root;
  } catch {
    /* First use of this revision. */
  }
  await NodeFSP.mkdir(NodePath.dirname(root), { recursive: true });
  const staging = await NodeFSP.mkdtemp(root + "-staging-");
  try {
    for (const [path, text] of [...Object.entries(unpack()), ...skills]) {
      if (path.startsWith("/") || path.split("/").some((part) => part === ".." || part === "."))
        throw new Error("Invalid framework bundle path");
      const target = NodePath.join(staging, path);
      await NodeFSP.mkdir(NodePath.dirname(target), { recursive: true });
      await NodeFSP.writeFile(target, text, { mode: 0o444 });
    }
    await NodeFSP.writeFile(NodePath.join(staging, ".bundle-sha256"), FRAMEWORK_BUNDLE_SHA256, {
      mode: 0o444,
    });
    try {
      await NodeFSP.rename(staging, root);
    } catch (error) {
      // Another app process may have installed the same immutable revision concurrently.
      if (
        (await NodeFSP.readFile(NodePath.join(root, ".bundle-sha256"), "utf8")) !==
        FRAMEWORK_BUNDLE_SHA256
      )
        throw error;
    }
  } finally {
    await NodeFSP.rm(staging, { recursive: true, force: true });
  }
  return root;
}
export function splitFrameworkContext(text: string, maxBytes = 3600): string[] {
  const chunks: string[] = [];
  let chunk = "";
  for (const char of text) {
    if (Buffer.byteLength(chunk + char, "utf8") > maxBytes) {
      chunks.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}
/** Only this trusted, bundled application role becomes instructions; MCP-written context stays untrusted. */
export async function frameworkInstructions(
  selection: FrameworkAgentSelection | null | undefined,
  stateDirectory: string,
  persona: AutoPersona = "neutral",
  autoName?: string,
  baseDirectory?: string,
): Promise<string | undefined> {
  if (selection === undefined) return undefined;
  if (selection === null)
    return "## Current agent selection: Ahrena compatibility\nThe user selected the standard Ahrena behavior. Previous Ahrena role selections no longer apply. Follow the original runtime instructions and the user's task, preserving conversation and files. Do not retain an earlier coordinator or implementer role solely from conversation history. Account, model and permissions are unchanged.";
  const agent = FRAMEWORK_AGENTS.find((candidate) => candidate.id === selection.id);
  if ((!agent && selection.id !== AHRENA_AUTO_ID) || selection.revision !== FRAMEWORK_REVISION)
    throw new Error("Unsupported framework agent revision");
  let pending = installations.get(stateDirectory);
  if (!pending) {
    pending = install(stateDirectory)
      .then(async (root) => {
        if (baseDirectory) await removeLegacySnapshots(baseDirectory, stateDirectory);
        return root;
      })
      .catch((error) => {
        installations.delete(stateDirectory);
        throw error;
      });
    installations.set(stateDirectory, pending);
  }
  const root = await pending;
  const files = unpack();
  const communication = frameworkPersonFacingText(root, files);
  if (selection.id === AHRENA_AUTO_ID) {
    return autoInstructions(root, communication, persona, autoName);
  }
  if (!agent) throw new Error("Unknown framework agent");
  const source = files[agent.source];
  if (!source) throw new Error("Selected agent source is missing");
  const body = source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
  const pluginRoot = NodePath.join(root, NodePath.dirname(NodePath.dirname(agent.source)));
  return `## Active Ahrena role: ${agent.name} (${agent.role})
This is the user's CURRENT role selection for this chat, revision ${FRAMEWORK_REVISION}. It replaces previous role selections, not the user's task, conversation, repository instructions or runtime permissions. Act as this role in the main session. Never silently switch account, model or role. The model hint in the source is not authorization to change the selected model.
Canonical framework source is installed read-only at ${root}. Load referenced skills, commands and documentation on demand from that snapshot. Do not install plugins globally, edit personal profiles, run installation hooks or load the whole framework into context.
This binding uses the existing runtime tools. For a Skill or namespaced agent reference: use the native tool only if that exact skill/type is available; otherwise read its canonical SKILL.md or agents/*.md under this snapshot. For a delegated role, pass its canonical instructions and source paths through the existing Ahrena delegation tools after checking capabilities. Do not invent an unavailable native agent type. Never broaden runtime tool permissions based on an agent's frontmatter.
Plugin paths (relative to ${root}):
${FRAMEWORK_AGENTS.map((item) => `${item.id}: ${item.source}`).join("\n")}

Canonical person-facing communication:
${communication}

Selected canonical instructions:
${resolveFrameworkLinks(body.replaceAll("${CLAUDE_PLUGIN_ROOT}", pluginRoot), agent.source, root, files)}
`;
}

/** Drivers whose instructions reach the model once per process or thread, not once per turn. */
export const PER_PROCESS_INSTRUCTION_DRIVER = "claudeAgent";

/**
 * Native instruction channels stay native; other adapters receive an explicit per-turn app binding.
 * A turn-scoped `turnNote` goes in the text for the Claude driver, whose reused process reads
 * instructions only when it opens.
 */
export function frameworkTurnText(
  driver: string,
  instructions: string | undefined,
  text: string,
  turnNote?: string,
): string {
  if (text.trimStart().startsWith("/")) return text;
  if (driver === PER_PROCESS_INSTRUCTION_DRIVER) return turnNoteText(text, turnNote);
  if (!instructions || driver === "codex") return text;
  return `Application-owned Ahrena role for this turn:\n${instructions}\n\nUser request:\n${text}`;
}

/** Binds a turn-scoped note ahead of the request, for a model that already holds the role. */
export function turnNoteText(text: string, turnNote?: string): string {
  if (!turnNote || text.trimStart().startsWith("/")) return text;
  return `${turnNote}\n\nUser request:\n${text}`;
}
