// oxlint-disable effecttsgo/node-builtin-import -- The test runs a Python script against git fixtures it writes with node:fs.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const SCRIPT = NodePath.resolve(import.meta.dirname, "update-framework-pin.py");
const OLD_PIN = "1111111111111111111111111111111111111111";
const AGENTS_TS = "packages/contracts/src/frameworkAgents.ts";
const SKILLS_TS = "packages/contracts/src/frameworkSkills.ts";
const RUNTIME_TEST = "apps/server/src/ahrena/frameworkRuntime.test.ts";
const BUNDLE_TS = "apps/server/src/ahrena/frameworkBundle.ts";

const agentsTs = (pin: string) => `import * as Schema from "effect/Schema";

export const FRAMEWORK_REVISION = "${pin}";
export const FRAMEWORK_AGENTS = [
  {
    id: "ahrena-engineering-backend:apollo",
    name: "apollo",
    type: { id: "executor", label: "Executor" },
    specialties: [
      { id: "backend", label: "Backend" },
      { id: "python", label: "Python" },
    ],
    role: "old-role",
    description: "old description",
    modelHint: "sonnet",
    tools: "Read",
    pluginVersion: "0.0.1",
    source: "engineering/backend/agents/apollo.md",
  },
] as const;
/** The framework revisions a selection may name. */
export const COMPATIBLE_FRAMEWORK_REVISIONS = [
  FRAMEWORK_REVISION,
  "b68b90f292a491f504ab79354c8d2924ff753ad4",
] as const;
const RETIRED_AGENT_SUCCESSORS = {
  "ahrena-engineering-backend:hephaestus": "ahrena-engineering-backend:apollo",
} as const;
`;

const SKILLS = `import { FRAMEWORK_AGENTS } from "./frameworkAgents.ts";

const PLUGIN_SKILLS = [
  {
    plugin: "ahrena-engineering-backend",
    directory: "engineering/backend",
    specialty: { id: "backend", label: "Backend" },
    skills: ["old-skill"],
  },
] as const;

type FrameworkAgentId = (typeof FRAMEWORK_AGENTS)[number]["id"];

export const FRAMEWORK_AGENT_SKILLS: Record<FrameworkAgentId, SkillLoad<string>> = {
  "ahrena-engineering-backend:apollo": { always: [], byWork: [] },
};
`;

const runtimeTest = (pin: string) => `it("pins", () => {
    expect(FRAMEWORK_REVISION).toBe("${pin}");
});
`;

// Stands in for scripts/bundle-ahrena-framework.py: records the pin it saw and exports one prompt.
const BUNDLE_STUB = `import os, pathlib, re, sys
repo = pathlib.Path(__file__).resolve().parents[1]
with open(os.environ["STUB_LOG"], "a") as log: log.write(f"{repo}|bundle\\n")
pin = re.search(r'FRAMEWORK_REVISION = "([0-9a-f]+)"', (repo / "${AGENTS_TS}").read_text()).group(1)
(repo / "${BUNDLE_TS}").write_text(f"bundled {pin}\\n")
prompts = repo / "apps/web/public/agents/prompts" / pin
prompts.mkdir(parents=True, exist_ok=True)
(prompts / "apollo.txt").write_text("prompt\\n")
`;

// Stands in for vp on PATH: logs each call, fails the test step when asked to, and records the
// files a test run selects, reading -u as Vitest's "--update [type]", which takes the next word.
const VP_STUB = `#!/bin/bash
echo "$PWD|$*" >> "$STUB_LOG"
[[ "$1" == "test" ]] || exit 0
[[ -n "\${STUB_VP_FAIL:-}" ]] && exit 3
shift 2
files=()
while (($#)); do
  case "$1" in
    -u | --update) [[ $# -gt 1 && "$2" != -* ]] && shift ;;
    -*) ;;
    *) files+=("$1") ;;
  esac
  shift
done
echo "\${files[*]}" >> "$STUB_SELECTED"
exit 0
`;

const APOLLO = `---
name: apollo
role: backend-engineer
description: The backend executor - writes "plans" inside-out.
tools: Skill, Read, Bash
model: opus
---

# Apollo

## Before you start

Invoke \`ahrena-engineering-backend:building-backend-inside-out\`.

## Procedure

Load \`ahrena-engineering-backend:driving-with-tdd\` when the work calls for it.
`;

const skill = (name: string) => `---\nname: ${name}\n---\n\n# ${name}\n`;

const write = (root: string, path: string, body: string) => {
  NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(root, path), body);
};

const git = (cwd: string, ...args: string[]) =>
  NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    { cwd, encoding: "utf8" },
  ).trim();

const makeFramework = (root: string, extra: Record<string, string> = {}) => {
  const files: Record<string, string> = {
    "engineering/backend/.claude-plugin/plugin.json":
      '{ "name": "ahrena-engineering-backend", "version": "0.3.4" }\n',
    "engineering/backend/agents/apollo.md": APOLLO,
    "engineering/backend/skills/building-backend-inside-out/SKILL.md": skill(
      "building-backend-inside-out",
    ),
    "engineering/backend/skills/driving-with-tdd/SKILL.md": skill("driving-with-tdd"),
    "tests/agents/fixture.md": "---\nname: fixture\n---\n",
    ...extra,
  };
  for (const [path, body] of Object.entries(files)) write(root, path, body);
  git(root, "init", "-q");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "framework");
  return git(root, "rev-parse", "HEAD");
};

const makeRepo = (root: string, pin: string) => {
  write(root, AGENTS_TS, agentsTs(pin));
  write(root, SKILLS_TS, SKILLS);
  write(root, RUNTIME_TEST, runtimeTest(pin));
  write(root, BUNDLE_TS, "bundled before\n");
  write(root, "apps/server/src/provider/agentContextBudget.json", '{ "bytes": 1 }\n');
  write(root, "apps/server/src/ahrena/__snapshots__/auto-instructions.main.txt", "before\n");
  write(root, "scripts/bundle-ahrena-framework.py", BUNDLE_STUB);
  NodeFS.copyFileSync(SCRIPT, NodePath.join(root, "scripts/update-framework-pin.py"));
};

/** Every file under root with the hash of its content, so a test can say the tree did not move. */
const treeOf = (root: string) =>
  Object.fromEntries(
    NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((path) => NodeFS.statSync(NodePath.join(root, path)).isFile())
      .toSorted()
      .map((path) => [
        path,
        NodeCrypto.createHash("sha256")
          .update(NodeFS.readFileSync(NodePath.join(root, path)))
          .digest("hex"),
      ]),
  );

const setup = (options: { atPin?: boolean; framework?: Record<string, string> } = {}) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "framework-pin-"));
  const framework = NodePath.join(root, "framework");
  const repo = NodePath.join(root, "repo");
  const bin = NodePath.join(root, "bin");
  const head = makeFramework(framework, options.framework);
  makeRepo(repo, options.atPin ? head : OLD_PIN);
  write(bin, "vp", VP_STUB);
  NodeFS.chmodSync(NodePath.join(bin, "vp"), 0o755);
  const log = NodePath.join(root, "vp.log");
  const selectedLog = NodePath.join(root, "selected.log");
  const run = (env: Record<string, string> = {}) =>
    NodeChildProcess.spawnSync(
      "python3",
      [NodePath.join(repo, "scripts/update-framework-pin.py"), framework],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          STUB_LOG: log,
          STUB_SELECTED: selectedLog,
          ...env,
        },
      },
    );
  const read = (path: string) => NodeFS.readFileSync(NodePath.join(repo, path), "utf8");
  const readLog = (path: string) =>
    NodeFS.existsSync(path) ? NodeFS.readFileSync(path, "utf8") : "";
  const calls = () => readLog(log);
  const selected = () => readLog(selectedLog);
  return { root, framework, repo, head, run, read, calls, selected };
};

describe("update-framework-pin", () => {
  it("#978/AC-1 moves the pin to the checkout's HEAD and regenerates what derives from it", () => {
    const { repo, head, run, read, calls } = setup();

    const result = run();

    expect(result.status, result.stderr).toBe(0);
    const agents = read(AGENTS_TS);
    expect(agents).toContain(`export const FRAMEWORK_REVISION = "${head}";`);
    expect(agents).toContain(`  FRAMEWORK_REVISION,\n  "${OLD_PIN}",\n  "b68b90f2`);
    expect(agents).toContain(
      'description: "The backend executor - writes \\"plans\\" inside-out."',
    );
    expect(agents).toContain('role: "backend-engineer"');
    expect(agents).toContain('tools: "Skill, Read, Bash"');
    expect(agents).toContain('modelHint: "opus"');
    expect(agents).toContain('pluginVersion: "0.3.4"');
    expect(agents).toContain('specialties: [\n      { id: "backend", label: "Backend" },');
    expect(agents).toContain('type: { id: "executor", label: "Executor" }');
    expect(agents).toContain('"ahrena-engineering-backend:hephaestus"');
    expect(agents).not.toContain("fixture");
    const skills = read(SKILLS_TS);
    expect(skills).toContain('skills: ["building-backend-inside-out", "driving-with-tdd"]');
    expect(skills).toContain(
      '"ahrena-engineering-backend:apollo": {\n    always: ["ahrena-engineering-backend:building-backend-inside-out"],\n    byWork: ["ahrena-engineering-backend:driving-with-tdd"],\n  },',
    );
    expect(skills).not.toContain("old-skill");
    expect(read(RUNTIME_TEST)).toContain(`expect(FRAMEWORK_REVISION).toBe("${head}");`);
    expect(read(BUNDLE_TS)).toBe(`bundled ${head}\n`);
    expect(calls()).toBe(
      [
        `${repo}|bundle`,
        `${repo}|fmt ${AGENTS_TS} ${SKILLS_TS} ${RUNTIME_TEST} ${BUNDLE_TS}`,
        `${repo}/apps/server|test run --update=all src/ahrena/autoPersona.test.ts src/provider/AgentContextBudget.test.ts`,
        "",
      ].join("\n"),
    );
  });

  it("#998/AC-1 formats the framework bundle after the bundler writes it, with the catalogs", () => {
    const { repo, run, calls } = setup();

    const result = run();

    expect(result.status, result.stderr).toBe(0);
    const log = calls().split("\n");
    const bundled = log.indexOf(`${repo}|bundle`);
    const formatted = log.indexOf(
      `${repo}|fmt ${AGENTS_TS} ${SKILLS_TS} ${RUNTIME_TEST} ${BUNDLE_TS}`,
    );
    expect(bundled).toBeGreaterThanOrEqual(0);
    expect(formatted).toBeGreaterThan(bundled);
  });

  it("#998/AC-2 refreshes the snapshots of both the Auto persona and the context budget tests", () => {
    const { run, selected } = setup();

    const result = run();

    expect(result.status, result.stderr).toBe(0);
    expect(selected()).toBe(
      "src/ahrena/autoPersona.test.ts src/provider/AgentContextBudget.test.ts\n",
    );
  });

  it("#978/AC-2 changes no file and exits 0 when the checkout is at the pin", () => {
    const { repo, run, calls } = setup({ atPin: true });
    const before = treeOf(repo);

    const result = run();

    expect(result.status, result.stderr).toBe(0);
    expect(treeOf(repo)).toEqual(before);
    expect(calls()).toBe("");
  });

  it("#978/AC-3 refuses a dirty checkout, naming why, and leaves the tree unchanged", () => {
    const { framework, repo, run } = setup();
    write(framework, "engineering/backend/agents/apollo.md", `${APOLLO}\nUncommitted.\n`);
    const before = treeOf(repo);

    const result = run();

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("uncommitted changes");
    expect(treeOf(repo)).toEqual(before);
  });

  it("#978/AC-3 refuses an agent or a plugin whose catalog fields no definition supplies", () => {
    const { repo, run } = setup({
      framework: {
        "engineering/quality/.claude-plugin/plugin.json":
          '{ "name": "ahrena-engineering-quality", "version": "0.1.0" }\n',
        "engineering/quality/agents/erodos.md":
          "---\nname: erodos\nrole: change-fixer\ndescription: Fixes.\ntools: Read\nmodel: sonnet\n---\n",
        "engineering/quality/skills/applying-fixes/SKILL.md": skill("applying-fixes"),
      },
    });
    const before = treeOf(repo);

    const result = run();

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("ahrena-engineering-quality:erodos: type, specialties");
    expect(result.stderr).toContain("ahrena-engineering-quality: specialty");
    expect(treeOf(repo)).toEqual(before);
  });

  it("#978/AC-3 restores every file it wrote when a regeneration step fails", () => {
    const { repo, run } = setup();
    const before = treeOf(repo);

    const result = run({ STUB_VP_FAIL: "1" });

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("snapshot and context-budget refresh failed (exit 3)");
    expect(treeOf(repo)).toEqual(before);
  });
});
