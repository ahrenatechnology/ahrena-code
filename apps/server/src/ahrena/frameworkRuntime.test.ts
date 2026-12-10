// @effect-diagnostics nodeBuiltinImport:off -- temporary filesystem integration fixture.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, it, expect } from "vite-plus/test";
import {
  DEFAULT_FRAMEWORK_AGENT,
  ATHENA_FRAMEWORK_AGENT,
  FRAMEWORK_REVISION,
  FrameworkAgentSelection,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  frameworkInstructions,
  frameworkTurnText,
  splitFrameworkContext,
} from "./frameworkRuntime.ts";
import { FRAMEWORK_BUNDLE_SHA256 } from "./frameworkBundle.ts";

describe("framework runtime binding", () => {
  it("installs a pinned snapshot once across concurrent turns without altering the compatibility path", async () => {
    const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ahrena-framework-"));
    try {
      expect(await frameworkInstructions(undefined, root)).toBeUndefined();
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
      const chunks = splitFrameworkContext(first!);
      expect(chunks.join("")).toBe(first);
      expect(chunks.every((chunk) => Buffer.byteLength(chunk) <= 3600)).toBe(true);
      const auto = await frameworkInstructions(DEFAULT_FRAMEWORK_AGENT, root);
      expect(auto).toContain("Ahrena Auto");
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
  it("rejects arbitrary roles and revisions at the wire boundary", () => {
    const decode = Schema.decodeUnknownSync(FrameworkAgentSelection);
    expect(() => decode({ ...DEFAULT_FRAMEWORK_AGENT, id: "../../user-profile" })).toThrow();
    expect(() => decode({ ...DEFAULT_FRAMEWORK_AGENT, revision: "main" })).toThrow();
  });
  it("upgrades saved roles from the previous catalog without restoring retired Hermes", () => {
    const decode = Schema.decodeUnknownSync(FrameworkAgentSelection);
    const revision = "2cd767a91e23f6384ee072d19eed7ee246b77fcc";
    expect(decode({ ...ATHENA_FRAMEWORK_AGENT, revision })).toEqual(ATHENA_FRAMEWORK_AGENT);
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
