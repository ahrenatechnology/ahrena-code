const assert = require("node:assert/strict");
const test = require("node:test");

const { evaluate, isProviderSpecificPath, outputLines } = require("./provider-parity.cjs");

const adapter = "apps/server/src/orchestration-v2/Adapters/claudeGhApiGuard.ts";

test("provider-named server files and provider packages trigger the check", () => {
  assert.equal(isProviderSpecificPath(adapter), true);
  assert.equal(
    isProviderSpecificPath("apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts"),
    true,
  );
  assert.equal(isProviderSpecificPath("apps/server/src/claude-history-worker.ts"), true);
  assert.equal(isProviderSpecificPath("packages/provider-kiro/src/server/KiroAdapter.ts"), true);
});

test("neutral, test and look-alike files do not trigger the check", () => {
  assert.equal(
    isProviderSpecificPath("apps/server/src/orchestration-v2/githubToolGuard.ts"),
    false,
  );
  assert.equal(
    isProviderSpecificPath("apps/server/src/orchestration-v2/Adapters/claudeGhApiGuard.test.ts"),
    false,
  );
  assert.equal(isProviderSpecificPath("apps/server/src/pipeline.ts"), false);
  assert.equal(
    isProviderSpecificPath("packages/provider-core/src/server/ProviderAdapter.ts"),
    false,
  );
  assert.equal(isProviderSpecificPath("apps/web/src/claudeBadge.tsx"), false);
});

test("an unrelated change passes without a Providers section", () => {
  const result = evaluate({ changedFiles: ["apps/web/src/App.tsx"], body: "## Problem\nx" });
  assert.equal(result.triggered, false);
  assert.deepEqual(result.errors, []);
});

test("a provider-named change without a Providers section fails", () => {
  const result = evaluate({ changedFiles: [adapter], body: "## Problem\nx\n## Verification\ny" });
  assert.equal(result.triggered, true);
  assert.match(result.errors[0], /no filled-in `## Providers` section/);
});

test("the template's comment alone does not fill the section", () => {
  const body = "## Providers\n\n<!-- Say which providers -->\n\n## Verification\ny";
  assert.match(evaluate({ changedFiles: [adapter], body }).errors[0], /no filled-in/);
});

test("a declared gap without a follow-up issue fails", () => {
  const body = "## Providers\nClaude: PreToolUse hook.\nCodex: not supported yet.\n";
  const result = evaluate({ changedFiles: [adapter], body });
  assert.deepEqual(result.errors, [
    'This provider gap links no follow-up issue: "Codex: not supported yet."',
  ]);
});

test("a declared gap with an issue passes", () => {
  const body =
    "## Providers\nClaude: PreToolUse hook.\nCodex: not supported, no hook API (https://github.com/o/r/issues/724).\n";
  assert.deepEqual(evaluate({ changedFiles: [adapter], body }).errors, []);
});

test("full coverage passes", () => {
  const body =
    "## Providers\nClaude: PreToolUse hook. Codex: command approval. ACP agents: permission request.";
  assert.deepEqual(evaluate({ changedFiles: [adapter], body }).errors, []);
});

test("a 'Claude only' commit triggers the check even on neutral files", () => {
  const result = evaluate({
    changedFiles: ["apps/server/src/orchestration-v2/githubToolGuard.ts"],
    commitMessages: ["feat: steer gh\n\nClaude only: other providers have no hook in this layer."],
    body: "## Providers\nClaude: hook.",
  });
  assert.equal(result.triggered, true);
  assert.match(result.errors[0], /names no gap/);
});

test("a 'Claude only' claim with a declared, tracked gap passes", () => {
  const result = evaluate({
    changedFiles: ["README.md"],
    commitMessages: ["Claude only for now"],
    body: "## Providers\nCodex: only command approval can carry it, tracked in #724.",
  });
  assert.deepEqual(result.errors, []);
});

test("an HTML entity is not an issue reference", () => {
  const body = "## Providers\nCodex: not supported &#39;yet&#39;.";
  assert.equal(evaluate({ changedFiles: [adapter], body }).errors.length, 1);
});

// The Actions runner also ends a line at a lone CR, ignores leading whitespace and reads `##[` anywhere.
function workflowCommands(result) {
  const { stdout, stderr } = outputLines(result);
  return [...stdout, ...stderr]
    .join("\n")
    .split(/\r\n?|\n/)
    .filter((line) => line.trimStart().startsWith("::") || /##\[/.test(line));
}

test("a lone CR in the body or a commit message emits no workflow command", () => {
  const result = evaluate({
    changedFiles: [adapter],
    commitMessages: ["Claude only for now\r::warning::x"],
    body: "## Providers\nCodex: not supported yet.\r::warning::x\n",
  });
  const commands = workflowCommands(result);
  assert.equal(commands.length, 1);
  assert.match(commands[0], /^::error::This provider gap/);
});

test("line breaks and percent signs in a file name are escaped", () => {
  const result = evaluate({
    changedFiles: ["apps/server/src/claude-100%\r\n::warning::x.ts"],
    body: "## Providers\nClaude: hook.",
  });
  assert.deepEqual(workflowCommands(result), []);
  assert.match(outputLines(result).stdout[0], /claude-100%25%0D%0A::warning::x\.ts/);
});

test("the legacy command form in a claim or a file name is not emitted", () => {
  const result = evaluate({
    changedFiles: ["apps/server/src/claude##[warning]x.ts"],
    commitMessages: ["Claude only ##[warning]x"],
    body: "## Providers\nCodex: not supported ##[warning]x.",
  });
  const { stdout, stderr } = outputLines(result);
  assert.deepEqual(
    [...stdout, ...stderr].filter((line) => line.includes("##[")),
    [],
  );
});
