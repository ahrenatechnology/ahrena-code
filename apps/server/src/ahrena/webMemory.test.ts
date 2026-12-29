// oxlint-disable effecttsgo/node-builtin-import -- The home folder the shell would expand.
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";

import { classifyMemoryResult, resultMayHoldMemory, resultTexts } from "./webMemory.ts";

describe("web memory", () => {
  it("#690/AC-4 reads the text a tool answered with as JSON", () => {
    assert.include(
      resultTexts([{ type: "text", text: JSON.stringify({ body: "orchid tiger" }) }]),
      "orchid tiger",
    );
  });

  it("#690/AC-4 takes a read of a memory store, and no other read, for memory text", () => {
    assert.isTrue(
      resultMayHoldMemory(
        "Read",
        { file_path: "~/.claude/projects/a/note.md" },
        { cwd: null, home },
      ),
    );
    assert.isFalse(
      resultMayHoldMemory("Read", { file_path: "/tmp/notes.md" }, { cwd: null, home }),
    );
  });

  const home = "/home/test";
  const account = NodePath.join(home, ".claude");
  const projects = NodePath.join(account, "projects");
  const bash = (command: string) => resultMayHoldMemory("Bash", { command }, { cwd: null, home });
  const grep = (input: Record<string, string>) =>
    resultMayHoldMemory("Grep", { pattern: "x", ...input }, { cwd: null, home });

  it("#690/AC-4 takes a command that reaches the account's memory store for memory text", () => {
    for (const command of [
      `cat ${projects}/-w-repo/memory/note.md`,
      `grep -r wire ${account}`,
      "grep -r wire ~/.claude",
      'cat "$HOME"/.claude/projects/-w-repo/memory/note.md',
      "cat ${HOME}/.claude/history.jsonl",
      "ls $CLAUDE_CONFIG_DIR",
      'cat "${CLAUDE_CONFIG_DIR}/projects/x/memory/a.md"',
      "find / -name MEMORY.md -exec cat {} +",
      "cd ~ && cat .claude/projects/x/memory/a.md",
      "cd; cat .claude/*/x/memory/a.md",
      "cd && grep -r wire .",
      "grep -r wire ~",
      "grep -r wire .claude",
      "grep -r wire ./.claude/ | head",
      "cat ../../.claude/history.jsonl",
      'cat "$ACCOUNT/.claude/history.jsonl"',
      "cat ~/.cl*/projects/*/memory/a.md",
      "cat projects/-w-repo/memory/a.md",
      "cat */memory/a.md",
      "cat memory/a.md",
      'cat "$STORE/memory/a.md"',
    ])
      assert.isTrue(bash(command), command);
  });

  it("#698/AC-2 recognizes Windows UNC stores and their ancestors in shell commands", () => {
    const options = {
      cwd: "C:/work",
      home: "C:/home",
      paths: NodePath.win32,
      roots: [NodePath.win32.resolve("//Host/Share/Team/Account/projects")],
      real: () => null,
    };
    for (const tool of ["Bash", "Monitor"]) {
      for (const command of [
        String.raw`cat '\\HOST\share\TEAM\account\projects\a\note.md'`,
        "rg billing //HOST/share/TEAM",
        "rg billing //HOST/share",
        "cat '//HOST/share/team/ACCOUNT/history.jsonl'",
      ])
        assert.isTrue(classifyMemoryResult(tool, { command }, options), command);
      assert.isFalse(
        classifyMemoryResult(tool, { command: "rg billing //HOST/share/public" }, options),
      );
    }
  });

  it("#698/AC-2 keeps spaces in shell operands when checking private ancestors", () => {
    const options = {
      cwd: "C:/work",
      home: "C:/home",
      paths: NodePath.win32,
      roots: [NodePath.win32.resolve("//Host/Share/Team Files/Account/projects")],
      real: () => null,
    };
    for (const tool of ["Bash", "Monitor"]) {
      for (const command of [
        'rg billing "//HOST/share/Team Files"',
        String.raw`C:\bin\RG.EXE billing '\\HOST\share\TEAM Files'`,
        String.raw`grep.exe -R billing "\\HOST\share\team files"`,
        String.raw`/bin/rg billing //HOST/share/Team\ Files`,
      ]) {
        assert.isTrue(classifyMemoryResult(tool, { command }, options), command);
        const publicCommand = command.replace(/team/i, "Public");
        assert.isFalse(
          classifyMemoryResult(tool, { command: publicCommand }, options),
          publicCommand,
        );
      }
    }
  });

  it.each(["Team's Files", "Team's", "Team&Files", "Team(Ops)", "Team=Files"])(
    "#698/AC-2 preserves literal punctuation in UNC ancestors named %s",
    (folder) => {
      const options = {
        cwd: "C:/work",
        home: "C:/home",
        paths: NodePath.win32,
        roots: [NodePath.win32.resolve(`//Host/Share/${folder}/Account/projects`)],
        real: () => null,
      };
      for (const tool of ["Bash", "Monitor"]) {
        for (const prefix of ["rg billing", "cat <"]) {
          const command = `${prefix} "//HOST/share/${folder}"`;
          assert.isTrue(classifyMemoryResult(tool, { command }, options), command);
          const publicCommand = command.replace(/['&()=]/g, "");
          assert.isFalse(
            classifyMemoryResult(tool, { command: publicCommand }, options),
            publicCommand,
          );
        }
      }
    },
  );

  it("#690/AC-4 takes a Monitor's command as a shell command", () => {
    const command = `cat ${projects}/-w-repo/memory/note.md`;
    assert.isTrue(resultMayHoldMemory("Monitor", { command }, { cwd: null, home }));
  });

  it("#690/AC-4 takes no project's own .claude folder or the word memory for memory text", () => {
    for (const command of [
      "cat /w/repo/.claude/worktrees/x/README.md",
      `cat ${home}/code/repo/.claude/worktrees/x/README.md`,
      "cat ~/code/repo/.claude/settings.json",
      "cat $PWD/.claude/worktrees/x/README.md",
      "rg memory docs/",
      "cat src/memory.ts",
      "git log HEAD~1 --grep=memory",
      "cat /w/repo/.claude/worktrees/x-y/docs/memory-notes.md",
    ])
      assert.isFalse(bash(command), command);
  });

  it("#690/AC-4 takes a search from a folder above the memory store for memory text", () => {
    for (const command of [
      "cat memory/*",
      "head memory/note*",
      'find / -path "*memory*"',
      "grep -r foo /home",
      "grep -r foo /home/",
      "grep -r foo /home/*",
      "grep -r foo /*",
      `rg foo ${NodePath.dirname(home)}`,
      "rg foo / | head",
      "rg --files $HOME/..",
      "grep -r --include=*.md foo /home/*/",
    ])
      assert.isTrue(bash(command), command);
  });

  it("#690/AC-4 takes no search of an ordinary folder for memory text", () => {
    for (const command of [
      'find . -path "*memory*"',
      "cat src/memory/*.ts",
      "cat memory/*.ts",
      "rg foo /w/repo",
      "grep -r foo .",
      "grep -r foo ../src",
      "ls /w/* /tmp/*.log",
      "cat /home-notes.txt",
      "rg foo /w/repo \\\n  --hidden",
      "curl https://example.com/",
    ])
      assert.isFalse(bash(command), command);
  });

  it("#690/AC-4 judges a Grep's path and glob the same way", () => {
    for (const input of [
      { path: projects },
      { path: account },
      { path: home },
      { path: "~/.claude" },
      { glob: "**/MEMORY.md" },
      { path: "/w", glob: ".claude/projects/**" },
    ])
      assert.isTrue(grep(input), JSON.stringify(input));
    for (const input of [
      { path: "/w/repo/.claude/worktrees/x" },
      { path: "/w/repo/docs", glob: "**/memory*.md" },
      { glob: "**/memory/*.ts" },
    ])
      assert.isFalse(grep(input), JSON.stringify(input));
  });

  it("#713/AC-5 judges a Grep from the folder the search runs in", () => {
    const grepFrom = (cwd: string | null, input: Record<string, string>, configDir = account) =>
      resultMayHoldMemory(
        "Grep",
        { pattern: "x", ...input },
        { cwd, home, claudeConfigDirs: [configDir] },
      );
    const code = NodePath.join(home, "code");
    const memory = NodePath.join(projects, "-w-repo", "memory");

    for (const [cwd, input] of [
      [home, { path: "." }],
      [code, { path: ".." }],
      [NodePath.join(code, "repo"), { path: "../.." }],
      [home, {}],
      [NodePath.dirname(home), { path: "" }],
      [memory, {}],
      [memory, { path: "." }],
    ] as const)
      assert.isTrue(grepFrom(cwd, input), `${cwd} ${JSON.stringify(input)}`);
    for (const input of [{ path: "." }, { path: "../src" }, {}])
      assert.isFalse(grepFrom("/w/repo", input), JSON.stringify(input));
    // A session with no folder searches from the server's.
    assert.isTrue(grepFrom(null, {}, NodePath.resolve("store")));
  });

  it("#942/AC-4 still takes a metadata read that reaches a private store for private text", () => {
    for (const command of [
      "du -sh ~/* 2>/dev/null",
      `ls ${projects}`,
      "ls ~/.claude/projects/-w-repo",
      "find ~ -maxdepth 1 -name '*.sh'",
      `stat ${projects}/-w-repo/a.jsonl`,
    ])
      assert.isTrue(bash(command), command);
  });
});
