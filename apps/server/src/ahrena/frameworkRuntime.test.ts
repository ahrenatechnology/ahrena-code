// oxlint-disable effecttsgo/node-builtin-import -- temporary filesystem integration fixture.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { describe, it, expect } from "vite-plus/test";
import {
  DEFAULT_FRAMEWORK_AGENT,
  ATHENA_FRAMEWORK_AGENT,
  FRAMEWORK_REVISION,
  FRAMEWORK_AGENTS,
  FRAMEWORK_SKILLS,
  FrameworkAgentSelection,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  frameworkInstructions,
  frameworkTurnText,
  splitFrameworkContext,
} from "./frameworkRuntime.ts";
import {
  builderOf,
  buildSkillOf,
  languageSkillsOf,
  LAYER_KINDS,
} from "../workflows/builtin/layers.ts";
import { autoExportText } from "./autoInstructions.ts";
import { FRAMEWORK_BUNDLE, FRAMEWORK_BUNDLE_SHA256 } from "./frameworkBundle.ts";

const encodeSelection = Schema.encodeSync(FrameworkAgentSelection);
const decodeCodexManifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      agents: Schema.optional(Schema.String),
      skills: Schema.optional(Schema.String),
    }),
  ),
);

const bundled: Record<string, string> = JSON.parse(
  NodeZlib.gunzipSync(Buffer.from(FRAMEWORK_BUNDLE, "base64")).toString("utf8"),
);
const bundledPaths = (pattern: RegExp) =>
  Object.keys(bundled)
    .filter((path) => pattern.test(path))
    .toSorted();
const frontmatter = (path: string, key: string) =>
  bundled[path]?.match(new RegExp(`^${key}: (.*)$`, "m"))?.[1];

describe("bundled framework and catalogs", () => {
  it("#703/AC-1 pins and bundles the framework commit with the new roster", () => {
    expect(FRAMEWORK_REVISION).toBe("18f880442c6e8757dcbff44f831155e3cabfc191");
    expect(FRAMEWORK_AGENTS.map((agent) => agent.source).toSorted()).toEqual(
      bundledPaths(/(^|\/)agents\/[^/]+\.md$/),
    );
    for (const agent of FRAMEWORK_AGENTS) {
      expect(agent.description, agent.id).toBe(frontmatter(agent.source, "description"));
      expect(agent.tools, agent.id).toBe(frontmatter(agent.source, "tools"));
      expect(agent.role, agent.id).toBe(frontmatter(agent.source, "role"));
      const manifest = NodePath.join(
        NodePath.dirname(NodePath.dirname(agent.source)),
        ".claude-plugin/plugin.json",
      );
      expect(agent.pluginVersion, agent.id).toBe(JSON.parse(bundled[manifest]!).version);
    }
  });

  it("#703/AC-3 catalogs exactly the skills the bundle ships, so none lacks a specialty", () => {
    expect(FRAMEWORK_SKILLS.map((skill) => skill.source).toSorted()).toEqual(
      bundledPaths(/(^|\/)skills\/[^/]+\/SKILL\.md$/),
    );
    for (const skill of FRAMEWORK_SKILLS) {
      const root = skill.source.slice(0, skill.source.indexOf("skills/"));
      const plugin = JSON.parse(bundled[`${root}.claude-plugin/plugin.json`]!).name;
      expect(skill.id).toBe(`${plugin}:${skill.name}`);
      expect(skill.name).toBe(frontmatter(skill.source, "name"));
    }
  });
});

describe("framework runtime binding", () => {
  it("installs a pinned snapshot once across concurrent turns without altering the compatibility path", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ahrena-framework-"));
    try {
      const [first, second] = await Promise.all([
        frameworkInstructions(ATHENA_FRAMEWORK_AGENT, root),
        frameworkInstructions(ATHENA_FRAMEWORK_AGENT, root),
      ]);
      expect(first).toEqual(second);
      expect(first).toContain("Athena");
      expect(first).toContain("main session");
      expect(first).toContain(FRAMEWORK_REVISION);
      const installed = NodePath.join(
        root,
        "framework",
        `${FRAMEWORK_REVISION}-${FRAMEWORK_BUNDLE_SHA256.slice(0, 12)}`,
      );
      expect(await NodeFSP.readFile(NodePath.join(installed, ".bundle-sha256"), "utf8")).toBe(
        FRAMEWORK_BUNDLE_SHA256,
      );
      expect(
        await NodeFSP.readFile(
          NodePath.join(installed, "engineering/development/agents/athena.md"),
          "utf8",
        ),
      ).toContain("Athena");
      expect(await NodeFSP.readFile(NodePath.join(installed, "LICENSE"), "utf8")).toContain(
        "Apache License",
      );
      const communication = (
        await NodeFSP.readFile(
          NodePath.join(installed, "foundation/rules/person-facing-text.md"),
          "utf8",
        )
      ).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
      for (const agent of FRAMEWORK_AGENTS) {
        const body = (
          await NodeFSP.readFile(NodePath.join(installed, agent.source), "utf8")
        ).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
        const instructions = await frameworkInstructions(
          { id: agent.id, revision: FRAMEWORK_REVISION },
          root,
        );
        const pluginRoot = NodePath.join(
          installed,
          NodePath.dirname(NodePath.dirname(agent.source)),
        );
        expect(instructions).toContain(body.replaceAll("${CLAUDE_PLUGIN_ROOT}", pluginRoot));
        expect(instructions).toContain(communication);
        const exported = new URL(
          `../../../web/public/agents/prompts/${FRAMEWORK_REVISION}/${NodePath.basename(agent.source, ".md")}.txt`,
          import.meta.url,
        );
        expect(await NodeFSP.readFile(exported, "utf8")).toBe(body);
      }
      const chunks = splitFrameworkContext(first!);
      expect(chunks.join("")).toBe(first);
      expect(chunks.every((chunk) => Buffer.byteLength(chunk) <= 3600)).toBe(true);
      const auto = await frameworkInstructions(DEFAULT_FRAMEWORK_AGENT, root);
      expect(auto).toContain("Ahrena Auto");
      expect(auto).toContain(communication);
      const autoExport = new URL(
        `../../../web/public/agents/prompts/${FRAMEWORK_REVISION}/auto.txt`,
        import.meta.url,
      );
      expect(await NodeFSP.readFile(autoExport, "utf8")).toBe(autoExportText(communication));
      expect(auto).toContain(autoExportText(communication));
      expect(auto).toContain("delegate_task");
      expect(auto).toContain("handoff");
      expect(auto).toContain("at most eight");
      expect(await frameworkInstructions(null, root)).toContain(
        "Previous Ahrena role selections no longer apply",
      );
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
  it("#326/AC-3 gives only Auto the persona text, and leaves a manual role and compatibility alone", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ahrena-framework-"));
    try {
      const neutral = await frameworkInstructions(DEFAULT_FRAMEWORK_AGENT, root);
      expect(await frameworkInstructions(DEFAULT_FRAMEWORK_AGENT, root, "neutral")).toBe(neutral);
      const product = await frameworkInstructions(DEFAULT_FRAMEWORK_AGENT, root, "product");
      expect(product).not.toBe(neutral);
      expect(product?.startsWith(neutral!)).toBe(true);
      expect(await frameworkInstructions(ATHENA_FRAMEWORK_AGENT, root, "product")).toBe(
        await frameworkInstructions(ATHENA_FRAMEWORK_AGENT, root),
      );
      expect(await frameworkInstructions(null, root, "delivery")).toBe(
        await frameworkInstructions(null, root),
      );
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });
  it("rejects arbitrary roles and revisions at the wire boundary", () => {
    const decode = Schema.decodeUnknownSync(FrameworkAgentSelection);
    expect(() => decode({ ...DEFAULT_FRAMEWORK_AGENT, id: "../../user-profile" })).toThrow();
    expect(() => decode({ ...DEFAULT_FRAMEWORK_AGENT, revision: "main" })).toThrow();
  });
  it("upgrades saved roles from the previous catalog without restoring retired Hermes", () => {
    const decode = Schema.decodeUnknownSync(FrameworkAgentSelection);
    const revision = "2cd767a91e23f6384ee072d19eed7ee246b77fcc";
    expect(decode({ ...ATHENA_FRAMEWORK_AGENT, revision })).toEqual(ATHENA_FRAMEWORK_AGENT);
    for (const id of [DEFAULT_FRAMEWORK_AGENT.id, ...FRAMEWORK_AGENTS.map((agent) => agent.id)]) {
      for (const pinned of [
        "7d8d7645efbd32931b1f51352ba35e8aa573853b",
        "b68b90f292a491f504ab79354c8d2924ff753ad4",
        "192b3158aab44496155c73a9818dfdbf363b6eb4",
      ]) {
        const migrated = decode({ id, revision: pinned });
        expect(encodeSelection(migrated)).toEqual({
          id,
          revision: FRAMEWORK_REVISION,
        });
        expect(migrated).toEqual({
          id,
          revision: FRAMEWORK_REVISION,
        });
      }
    }
    expect(decode({ id: "ahrena-engineering-delivery:hermes", revision })).toEqual(
      ATHENA_FRAMEWORK_AGENT,
    );
  });
  it("splits UTF-8 context without losing characters at Codex's per-entry cap", () => {
    const text = "Ação 🧡 ".repeat(1500);
    const chunks = splitFrameworkContext(text);
    expect(chunks.join("")).toBe(text);
    expect(chunks.every((chunk) => Buffer.byteLength(chunk) <= 3600)).toBe(true);
  });
});

it("binds specialists for arbitrary provider drivers without rewriting native commands or user text", () => {
  for (const driver of ["antigravity", "opencode", "pi", "acp-custom", "future-provider"]) {
    const text = frameworkTurnText(
      driver,
      "Canonical specialist: Themis. Delegate backlog analysis.",
      "Analyze backlog",
    );
    expect(text).toContain("Canonical specialist: Themis");
    expect(text).toContain("User request:\nAnalyze backlog");
    expect(frameworkTurnText(driver, undefined, "Analyze backlog")).toBe("Analyze backlog");
    expect(frameworkTurnText(driver, "instructions", "/compact")).toBe("/compact");
  }
  for (const driver of ["claudeAgent", "codex"])
    expect(frameworkTurnText(driver, "native instructions", "Analyze backlog")).toBe(
      "Analyze backlog",
    );
});

it("delivers a per-turn routing note in the text only for the driver that reads instructions once per process", () => {
  expect(frameworkTurnText("claudeAgent", "role", "Reply to Ana", "Routing resolved.")).toBe(
    "Routing resolved.\n\nUser request:\nReply to Ana",
  );
  expect(frameworkTurnText("claudeAgent", "role", "/compact", "Routing resolved.")).toBe(
    "/compact",
  );
  for (const driver of ["codex", "opencode"])
    expect(frameworkTurnText(driver, undefined, "Reply to Ana", "Routing resolved.")).toBe(
      "Reply to Ana",
    );
});

describe("the bundled framework installed for Codex", () => {
  /** The skills the workflow names in its briefs, besides the ones it picks per layer. */
  const BRIEFED = [
    "ahrena-contributing:opening-issues",
    "ahrena-contributing:planning-changes",
    "ahrena-contributing:stacking-pull-requests",
    "ahrena-engineering-development:orchestrating-development",
    "ahrena-engineering-development:routing-concern",
    "ahrena-engineering-fundamentals:querying-the-code-graph",
    "ahrena-engineering-fundamentals:reading-the-component-map",
    "ahrena-engineering-quality:applying-fixes",
    "ahrena-engineering-quality:publishing-review-verdicts",
    "ahrena-engineering-quality:reviewing-diffs",
  ];

  it("#704/AC-10 resolves every agent and workflow skill through the Codex manifests", async () => {
    const state = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-codex-install-"));
    try {
      await frameworkInstructions(
        { id: ATHENA_FRAMEWORK_AGENT.id, revision: FRAMEWORK_REVISION },
        state,
      );
      const installed = NodePath.join(
        state,
        "framework",
        `${FRAMEWORK_REVISION}-${FRAMEWORK_BUNDLE_SHA256.slice(0, 12)}`,
      );
      const manifests = await Promise.all(
        (await NodeFSP.readdir(installed, { recursive: true }))
          .filter((path) => path.endsWith(NodePath.join(".codex-plugin", "plugin.json")))
          .map(async (path) => ({
            root: NodePath.join(installed, NodePath.dirname(NodePath.dirname(path))),
            manifest: decodeCodexManifest(
              await NodeFSP.readFile(NodePath.join(installed, path), "utf8"),
            ),
          })),
      );
      const fileOf = async (id: string, directory: "agents" | "skills") => {
        const [plugin, name] = id.split(":") as [string, string];
        const found = manifests.find(({ manifest }) => manifest.name === plugin);
        const relative = found?.manifest[directory];
        expect(relative, `${id}: ${plugin} declares no ${directory}`).toBeDefined();
        const file = NodePath.join(
          found!.root,
          relative!,
          directory === "agents" ? `${name}.md` : NodePath.join(name, "SKILL.md"),
        );
        expect((await NodeFSP.stat(file)).isFile(), id).toBe(true);
        return NodePath.relative(installed, file);
      };

      for (const agent of FRAMEWORK_AGENTS) {
        expect(await fileOf(agent.id, "agents")).toBe(NodePath.normalize(agent.source));
      }
      const catalog = new Set<string>(FRAMEWORK_AGENTS.map((agent) => agent.id));
      for (const agent of [
        ...LAYER_KINDS.map(builderOf),
        "ahrena-engineering-quality:erodos",
        "ahrena-engineering-code-review:argos",
      ]) {
        expect(catalog, agent).toContain(agent);
      }
      for (const skill of new Set([
        ...LAYER_KINDS.map(buildSkillOf),
        ...languageSkillsOf(["a.ts", "a.py", "a.go", "a.rs"]),
        ...BRIEFED,
      ])) {
        await fileOf(skill, "skills");
      }
    } finally {
      await NodeFSP.rm(state, { recursive: true, force: true });
    }
  });
});

describe("the installed roster", () => {
  const helios = `ahrena-engineering-devops:helios (helios, executor, devops-engineer)`;
  const roster = (text = "") => {
    expect(text).toContain(helios);
    for (const agent of FRAMEWORK_AGENTS) expect(text, agent.id).toContain(`- ${agent.id} (`);
    expect(text).toContain(FRAMEWORK_REVISION);
    expect(text).toMatch(/even if a person has the same name/);
    expect(text).toMatch(/only when the message is truly ambiguous/);
  };

  it("#861/AC-A reaches compatibility, never-set and every role selection", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ahrena-roster-"));
    try {
      roster(await frameworkInstructions(null, root));
      roster(await frameworkInstructions(undefined, root));
      for (const { id } of FRAMEWORK_AGENTS)
        roster(await frameworkInstructions({ id, revision: FRAMEWORK_REVISION }, root));
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("#861/AC-A leaves a chat that cannot delegate as it was", async () => {
    expect(await frameworkInstructions(undefined, "", "neutral", false)).toBeUndefined();
    const compatibility = await frameworkInstructions(null, "", "neutral", false);
    expect(compatibility).toContain("Ahrena compatibility");
    expect(compatibility).not.toContain(helios);
  });

  it("#861/AC-A tells a role to hand work over only where it can delegate, within its role", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ahrena-roster-"));
    try {
      const able = await frameworkInstructions(ATHENA_FRAMEWORK_AGENT, root);
      expect(able).toContain("Hand it over with your first action, within what your role allows:");
      const unable = await frameworkInstructions(ATHENA_FRAMEWORK_AGENT, root, "neutral", false);
      roster(unable);
      expect(unable).not.toContain("Hand it over");
      expect(unable).not.toContain("delegate_task with agentSelection");
      expect(unable).toContain(" Source: ");
    } finally {
      await NodeFSP.rm(root, { recursive: true, force: true });
    }
  });

  it("#861/AC-D reaches per-turn drivers without presenting a never-set selection as a role", async () => {
    const never = await frameworkInstructions(undefined, "");
    for (const driver of ["opencode", "pi", "acp-custom"]) {
      const text = frameworkTurnText(driver, never, "Ask Helios", undefined, false);
      expect(text).toContain(helios);
      expect(text).toContain("User request:\nAsk Helios");
      expect(text).not.toContain("role for this turn");
    }
    for (const driver of ["claudeAgent", "codex"])
      expect(frameworkTurnText(driver, never, "Ask Helios", undefined, false)).toBe("Ask Helios");
  });
});
