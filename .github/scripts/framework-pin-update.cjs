// Steps of .github/workflows/framework-pin-update.yml: fetch the framework, stage the
// regenerated pin as a patch, and publish that patch as the one pin-update pull request.
const { spawnSync } = require("node:child_process");
const { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const FRAMEWORK_REMOTE = "https://github.com/ahrenatechnology/ahrena-framework.git";
const FRAMEWORK_COMPARE = "https://github.com/ahrenatechnology/ahrena-framework/compare";
const BRANCH = "chore/framework-pin-update";
const BASE = "main";
const AGENTS_TS = "packages/contracts/src/frameworkAgents.ts";
// Every file scripts/update-framework-pin.py writes; nothing else enters the patch.
const PIN_FILES = [
  AGENTS_TS,
  "packages/contracts/src/frameworkSkills.ts",
  "apps/server/src/ahrena/frameworkRuntime.test.ts",
  "apps/server/src/ahrena/frameworkBundle.ts",
  "apps/server/src/ahrena/__snapshots__/auto-instructions.main.txt",
  "apps/server/src/ahrena/__snapshots__/auto-coordination-prompt.main.txt",
  "apps/server/src/provider/agentContextBudget.json",
];
const PROMPTS_DIR = "apps/web/public/agents/prompts";
const TRAILER = "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>";

const allowed = (path) =>
  PIN_FILES.includes(path) || new RegExp(`^${PROMPTS_DIR}/[0-9a-f]{40}/[^/]+$`).test(path);

// Node's default child-process buffer is 1 MiB and the bundle's diff is larger; past the
// limit spawnSync stops with ENOBUFS and hands back truncated output.
const MAX_OUTPUT = 512 * 1024 * 1024;

// The whole stdout of a command that exited 0, or an error: never a partial read.
function capture(
  command,
  args,
  { cwd, env, input, encoding = "utf8", maxBuffer = MAX_OUTPUT } = {},
) {
  const result = spawnSync(command, args, { cwd, env, input, encoding, maxBuffer });
  const name = `${command} ${args[0]} ${args[1] ?? ""}`.trim();
  if (result.error) throw new Error(`${name} failed: ${result.error.message}`);
  if (result.status !== 0) {
    const stderr = String(result.stderr ?? "").trim();
    throw new Error(`${name} failed (exit ${result.status ?? result.signal}): ${stderr}`);
  }
  return result.stdout;
}

const run = (command, args, options) => capture(command, args, options).trim();

function resolveRevision(requested) {
  if (requested === undefined || requested === "") return null;
  if (!/^[0-9a-fA-F]{40}$/.test(requested)) {
    throw new Error("the requested framework revision must be 40 hexadecimal characters");
  }
  return requested.toLowerCase();
}

function fetchFramework({ dir, requested, remote = FRAMEWORK_REMOTE }) {
  const revision = resolveRevision(requested);
  run("git", ["init", "-q", dir]);
  run("git", ["-C", dir, "fetch", "-q", "--depth", "1", remote, revision ?? BASE]);
  run("git", ["-C", dir, "checkout", "-q", "--detach", "FETCH_HEAD"]);
  return run("git", ["-C", dir, "rev-parse", "HEAD"]);
}

const pinIn = (text) => {
  const found = /FRAMEWORK_REVISION = "([0-9a-f]{40})"/.exec(text);
  if (!found) throw new Error(`cannot read FRAMEWORK_REVISION in ${AGENTS_TS}`);
  return found[1];
};

function stage({ cwd, patch, maxBuffer = MAX_OUTPUT }) {
  const options = { cwd, maxBuffer };
  const base = run("git", ["rev-parse", "HEAD"], options);
  const previous = pinIn(run("git", ["show", `HEAD:${AGENTS_TS}`], options));
  const head = pinIn(readFileSync(join(cwd, AGENTS_TS), "utf8"));
  if (head === previous) return { changed: false, previous, head, base };
  // An install can touch other files; only the ones the pin script writes are staged.
  const changed = capture(
    "git",
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    options,
  )
    .split("\0")
    .filter(Boolean)
    .map((entry) => entry.slice(3))
    .filter(allowed);
  run("git", ["add", "-A", "--", ...changed], options);
  const diff = capture("git", ["diff", "--cached", "--binary"], { ...options, encoding: "buffer" });
  writeFileSync(patch, diff);
  return { changed: true, previous, head, base };
}

const runGh = (args, { cwd, env }) => run("gh", args, { cwd, env });

function publish({ cwd, patch, env, gh: callGh = runGh }) {
  const git = (args, input) => run("git", args, { cwd, env, input });
  const gh = (verb, number, flags) =>
    callGh(["pr", verb, ...(number ? [number] : []), "--repo", env.GITHUB_REPOSITORY, ...flags], {
      cwd,
      env,
    });
  git(["apply", "--index", "--binary", patch]);
  const outside = git(["diff", "--cached", "--name-only"])
    .split("\n")
    .filter((path) => !allowed(path));
  if (outside.length > 0)
    throw new Error(`the patch reaches past the pin files: ${outside.join(", ")}`);
  const previous = pinIn(git(["show", `HEAD:${AGENTS_TS}`]));
  const head = pinIn(readFileSync(join(cwd, AGENTS_TS), "utf8"));
  if (head === previous) throw new Error("the patch does not move the framework pin");

  const title = `chore(agents): bump framework revision to ${head.slice(0, 7)}`;
  const compare = `${FRAMEWORK_COMPARE}/${previous}...${head}`;
  const message = [
    title,
    "",
    `Moves the framework pin from ${previous} to ${head} and regenerates the files derived from it.`,
    "",
    "Refs #977",
    "",
    TRAILER,
    "",
  ].join("\n");
  git(["checkout", "-q", "-B", BRANCH]);
  git(
    [
      "-c",
      `user.name=${env.BOT_NAME}`,
      "-c",
      `user.email=${env.BOT_EMAIL}`,
      "commit",
      "-q",
      "--no-verify",
      "-F",
      "-",
    ],
    message,
  );
  // The branch is rebuilt on main each run, so it replaces whatever an earlier run pushed.
  git(["push", "-q", "--force", "origin", `HEAD:refs/heads/${BRANCH}`]);

  const runUrl = env.GITHUB_RUN_ID
    ? `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`
    : null;
  const body = [
    `Moves the ahrena-framework pin to \`${head}\` and regenerates the bundle, catalogs, prompts and snapshots derived from it.`,
    "",
    `Framework changes: ${compare}`,
    "",
    ...(runUrl ? [`Opened by the framework pin update workflow: ${runUrl}`, ""] : []),
    "Refs #977",
    "",
  ].join("\n");
  const scratch = mkdtempSync(join(tmpdir(), "framework-pin-body-"));
  const bodyFile = join(scratch, "body.md");
  writeFileSync(bodyFile, body);
  try {
    const open = gh("list", null, [
      "--head",
      BRANCH,
      "--base",
      BASE,
      "--state",
      "open",
      "--json",
      "number",
      "--jq",
      ".[0].number // empty",
    ]);
    let number = open.split("\n")[0].trim();
    const created = number === "";
    if (created) {
      const url = gh("create", null, [
        "--base",
        BASE,
        "--head",
        BRANCH,
        "--title",
        title,
        "--body-file",
        bodyFile,
      ]);
      number = /\/pull\/(\d+)\s*$/.exec(url)?.[1] ?? "";
      if (number === "") throw new Error("gh pr create returned no pull request URL");
    } else {
      gh("edit", number, ["--title", title, "--body-file", bodyFile]);
    }
    // Ahrena Auto Merge enqueues it once Argos approves; GitHub's auto-merge is the other path.
    gh("merge", number, ["--auto", "--squash"]);
    return { number, created };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function output(values) {
  const lines = Object.entries(values)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines);
  process.stdout.write(lines);
}

function main([command, path]) {
  if (command === "fetch" && path) {
    output({ sha: fetchFramework({ dir: path, requested: process.env.REQUESTED_SHA }) });
  } else if (command === "stage" && path) {
    output(stage({ cwd: process.cwd(), patch: path }));
  } else if (command === "publish" && path) {
    output(publish({ cwd: process.cwd(), patch: path, env: process.env }));
  } else {
    throw new Error(
      "usage: framework-pin-update.cjs fetch <dir> | stage <patch> | publish <patch>",
    );
  }
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`framework-pin-update: ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { BRANCH, allowed, fetchFramework, publish, resolveRevision, stage };
