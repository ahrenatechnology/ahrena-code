// oxlint-disable effecttsgo/node-builtin-import -- temporary filesystem and git repository fixtures.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  excludeLocalFrameworkLevel,
  frameworkLevels,
  resolveFrameworkArtifact,
} from "./frameworkLevels.ts";

const temporaryDirectories: string[] = [];
const temporaryDirectory = async (): Promise<string> => {
  const directory = await NodeFSP.realpath(
    await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "framework-levels-")),
  );
  temporaryDirectories.push(directory);
  return directory;
};
afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => NodeFSP.rm(directory, { recursive: true, force: true })),
  );
});
const writeText = async (path: string, text: string): Promise<void> => {
  await NodeFSP.mkdir(NodePath.dirname(path), { recursive: true });
  await NodeFSP.writeFile(path, text);
};
const isolatedGitEnvironment = (home: string): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  HOME: home,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: NodePath.join(home, "gitconfig"),
});
const git = (cwd: string, home: string, ...args: string[]): string =>
  NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
    { cwd, env: isolatedGitEnvironment(home), encoding: "utf8" },
  );

const RELATIVE_PATHS = ["auto/skills/routing.md", "foundation/rules/person-facing-text.md"];
const fourLevels = async () => {
  const base = await temporaryDirectory();
  const bundledRoot = NodePath.join(base, "bundled");
  const home = NodePath.join(base, "home");
  const projectRoot = NodePath.join(base, "project");
  return {
    bundledRoot,
    home,
    projectRoot,
    levels: frameworkLevels({ bundledRoot, home, projectRoot }),
    files: {
      bundled: (relative: string) => NodePath.join(bundledRoot, relative),
      global: (relative: string) => NodePath.join(home, ".ahrena", relative),
      project: (relative: string) => NodePath.join(projectRoot, ".ahrena", relative),
      local: (relative: string) => NodePath.join(projectRoot, ".ahrena", "local", relative),
    },
  };
};

describe("frameworkLevels", () => {
  it("orders bundled, global, project and local, lowest first", () => {
    const levels = frameworkLevels({ bundledRoot: "/b", home: "/h", projectRoot: "/p" });
    expect(levels.map(({ name, root }) => [name, root])).toEqual([
      ["bundled", "/b"],
      ["global", NodePath.join("/h", ".ahrena")],
      ["project", NodePath.join("/p", ".ahrena")],
      ["local", NodePath.join("/p", ".ahrena", "local")],
    ]);
  });

  it("has no project or local level without a project root", () => {
    const levels = frameworkLevels({ bundledRoot: "/b", home: "/h" });
    expect(levels.map(({ name }) => name)).toEqual(["bundled", "global"]);
  });
});

describe("resolveFrameworkArtifact", () => {
  it.each(RELATIVE_PATHS)(
    "#925/AC-3 resolves %s from the highest level, bundled < global < project < local",
    async (relative) => {
      const { levels, files } = await fourLevels();
      const order = ["bundled", "global", "project", "local"] as const;
      for (const level of order) {
        await writeText(files[level](relative), level);
        const resolved = await resolveFrameworkArtifact(relative, levels);
        expect(resolved).toEqual({ path: files[level](relative), level });
        expect(await NodeFSP.readFile(resolved!.path, "utf8")).toBe(level);
      }
    },
  );

  it("#925/AC-3 skips a missing level and returns null when no level defines the path", async () => {
    const { levels, files } = await fourLevels();
    const relative = "auto/skills/routing.md";
    expect(await resolveFrameworkArtifact(relative, levels)).toBeNull();
    await writeText(files.bundled(relative), "bundled");
    await writeText(files.project(relative), "project");
    expect(await resolveFrameworkArtifact(relative, levels)).toEqual({
      path: files.project(relative),
      level: "project",
    });
  });

  it("never reads the local folder as part of the project level", async () => {
    const { levels, files, projectRoot } = await fourLevels();
    await writeText(files.local("auto/skills/routing.md"), "local");
    expect(await resolveFrameworkArtifact("local/auto/skills/routing.md", levels)).toBeNull();
    const projectOnly = frameworkLevels({
      bundledRoot: "/missing",
      home: "/missing",
      projectRoot,
    }).filter(({ name }) => name === "project");
    expect(await resolveFrameworkArtifact("local/auto/skills/routing.md", projectOnly)).toBeNull();
  });

  it("#925/AC-5 refuses traversal, dot segments and absolute paths", async () => {
    const { levels } = await fourLevels();
    for (const relative of ["../secret.md", "auto/../../x.md", "./auto/x.md", "/etc/passwd", ""]) {
      await expect(resolveFrameworkArtifact(relative, levels)).rejects.toThrow(
        "Invalid framework artifact path",
      );
    }
  });

  it("#925/AC-5 refuses a file whose real path escapes its level root", async () => {
    const { levels, files, projectRoot } = await fourLevels();
    const outside = NodePath.join(NodePath.dirname(projectRoot), "outside.md");
    await writeText(outside, "outside");
    await writeText(files.bundled("auto/skills/routing.md"), "bundled");
    await NodeFSP.mkdir(NodePath.dirname(files.project("auto/skills/routing.md")), {
      recursive: true,
    });
    await NodeFSP.symlink(outside, files.project("auto/skills/routing.md"));
    await NodeFSP.mkdir(NodePath.dirname(files.global("foundation/rules/x.md")), {
      recursive: true,
    });
    await NodeFSP.symlink(
      NodePath.dirname(outside),
      NodePath.join(NodePath.dirname(files.global("foundation/rules/x.md")), "escape"),
    );
    expect(await resolveFrameworkArtifact("auto/skills/routing.md", levels)).toEqual({
      path: files.bundled("auto/skills/routing.md"),
      level: "bundled",
    });
    expect(await resolveFrameworkArtifact("foundation/rules/escape/outside.md", levels)).toBeNull();
  });

  it("#925/AC-5 refuses a project-level symlink into the local folder", async () => {
    const { levels, files } = await fourLevels();
    await writeText(files.local("private.md"), "local");
    await NodeFSP.mkdir(NodePath.dirname(files.project("auto/skills/routing.md")), {
      recursive: true,
    });
    await NodeFSP.symlink(files.local("private.md"), files.project("auto/skills/routing.md"));
    const projectOnly = levels.filter(({ name }) => name === "project");
    expect(await resolveFrameworkArtifact("auto/skills/routing.md", projectOnly)).toBeNull();
  });

  it("#925/AC-5 only reads a level file: an executable file is resolved, never run", async () => {
    const { levels, files, projectRoot } = await fourLevels();
    const marker = NodePath.join(projectRoot, "ran");
    await writeText(files.local("auto/skills/routing.md"), `#!/bin/sh\ntouch ${marker}\n`);
    await NodeFSP.chmod(files.local("auto/skills/routing.md"), 0o755);
    expect(await resolveFrameworkArtifact("auto/skills/routing.md", levels)).toEqual({
      path: files.local("auto/skills/routing.md"),
      level: "local",
    });
    await expect(NodeFSP.access(marker)).rejects.toThrow();
  });
});

describe("excludeLocalFrameworkLevel", () => {
  const repository = async () => {
    const base = await temporaryDirectory();
    const home = NodePath.join(base, "home");
    const root = NodePath.join(base, "repository");
    await NodeFSP.mkdir(home, { recursive: true });
    await writeText(NodePath.join(root, "README.md"), "readme\n");
    await writeText(NodePath.join(root, ".ahrena", "agents", "shared.md"), "shared\n");
    git(root, home, "init", "-q");
    git(root, home, "add", ".");
    git(root, home, "commit", "-q", "-m", "init");
    return { base, home, root };
  };
  const excludeLines = async (root: string, home: string): Promise<string[]> => {
    const common = NodePath.resolve(root, git(root, home, "rev-parse", "--git-common-dir").trim());
    const text = await NodeFSP.readFile(NodePath.join(common, "info", "exclude"), "utf8");
    return text.split("\n").filter((line) => line === "/.ahrena/local/");
  };

  it("#925/AC-4 adds /.ahrena/local/ to info/exclude once, with no tracked change", async () => {
    const { home, root } = await repository();
    await writeText(NodePath.join(root, ".ahrena", "local", "mine.md"), "mine\n");
    expect(await excludeLocalFrameworkLevel(root)).toBe(true);
    expect(await excludeLocalFrameworkLevel(root)).toBe(false);
    expect(await excludeLines(root, home)).toHaveLength(1);
    expect(git(root, home, "status", "--porcelain")).toBe("");
  });

  it("#925/AC-4 adds the line once for a worktree, in the shared info/exclude", async () => {
    const { base, home, root } = await repository();
    const worktree = NodePath.join(base, "worktree");
    git(root, home, "worktree", "add", "-q", worktree);
    await writeText(NodePath.join(worktree, ".ahrena", "local", "mine.md"), "mine\n");
    expect(await excludeLocalFrameworkLevel(worktree)).toBe(true);
    expect(await excludeLocalFrameworkLevel(worktree)).toBe(false);
    expect(await excludeLocalFrameworkLevel(root)).toBe(false);
    expect(await excludeLines(worktree, home)).toHaveLength(1);
    expect(git(worktree, home, "status", "--porcelain")).toBe("");
  });

  it("#925/AC-4 writes nothing without a local folder or a repository", async () => {
    const { home, root } = await repository();
    expect(await excludeLocalFrameworkLevel(root)).toBe(false);
    expect(await excludeLines(root, home)).toHaveLength(0);
    const plain = await temporaryDirectory();
    await NodeFSP.mkdir(NodePath.join(plain, ".ahrena", "local"), { recursive: true });
    expect(await excludeLocalFrameworkLevel(plain)).toBe(false);
    expect(await NodeFSP.readdir(plain)).toEqual([".ahrena"]);
  });
});
