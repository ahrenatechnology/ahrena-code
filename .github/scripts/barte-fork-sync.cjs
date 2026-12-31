const { spawnSync } = require("node:child_process");
const { appendFileSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const basicCredential = (token) => Buffer.from(`x-access-token:${token}`).toString("base64");

// The token travels in git's environment, never in a URL or an argument.
function authEnv(token) {
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basicCredential(token)}`,
  };
}

function scrub(text, token) {
  if (!token) return text;
  return text.replaceAll(basicCredential(token), "***").replaceAll(token, "***");
}

function syncFork({ upstreamUrl, forkUrl, branch = "main", gitEnv = {}, token, log }) {
  const work = mkdtempSync(join(tmpdir(), "barte-fork-sync-"));
  const git = (env, ...args) => {
    const result = spawnSync("git", args, {
      cwd: work,
      encoding: "utf8",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.status !== 0) {
      const detail = result.error ? String(result.error) : result.stderr.trim();
      throw new Error(scrub(`git ${args[0]} failed: ${detail}`, token));
    }
    return result.stdout.trim();
  };
  const ref = `refs/heads/${branch}`;
  try {
    git({}, "init", "-q", "--bare");
    git({}, "fetch", "-q", "--no-tags", upstreamUrl, `${ref}:refs/sync/upstream`);
    git(gitEnv, "fetch", "-q", "--no-tags", forkUrl, `${ref}:refs/sync/fork`);
    const upstream = git({}, "rev-parse", "refs/sync/upstream");
    const fork = git({}, "rev-parse", "refs/sync/fork");
    if (upstream === fork) {
      log(`nothing to bring: fork ${branch} is already at ${fork}`);
      return { brought: 0, from: fork, to: fork };
    }
    const own = git({}, "log", "--format=%H %s", `${upstream}..${fork}`);
    if (own) {
      const commits = own.split("\n");
      for (const commit of commits) log(commit);
      throw new Error(
        `the fork's ${branch} carries ${commits.length} commit(s) this repository does not have; nothing was changed`,
      );
    }
    const brought = Number(git({}, "rev-list", "--count", `${fork}..${upstream}`));
    git(gitEnv, "push", "-q", forkUrl, `${upstream}:${ref}`);
    log(`brought ${brought} commit(s): ${fork}..${upstream}`);
    return { brought, from: fork, to: upstream };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function main() {
  const { FORK_TOKEN, FORK_REPOSITORY, UPSTREAM_REPOSITORY, GITHUB_STEP_SUMMARY } = process.env;
  const summary = (line) => {
    if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${line}\n`);
  };
  try {
    if (!FORK_TOKEN || !FORK_REPOSITORY || !UPSTREAM_REPOSITORY) {
      throw new Error("FORK_TOKEN, FORK_REPOSITORY and UPSTREAM_REPOSITORY are required");
    }
    let last = "";
    syncFork({
      upstreamUrl: `https://github.com/${UPSTREAM_REPOSITORY}.git`,
      forkUrl: `https://github.com/${FORK_REPOSITORY}.git`,
      gitEnv: authEnv(FORK_TOKEN),
      token: FORK_TOKEN,
      log: (line) => {
        last = line;
        console.log(line);
      },
    });
    summary(`${FORK_REPOSITORY} from ${UPSTREAM_REPOSITORY}: ${last}`);
  } catch (error) {
    const message = scrub(String(error.message), FORK_TOKEN);
    console.error(`::error::${message.replaceAll("\n", "%0A")}`);
    summary(`Sync failed: ${message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { authEnv, scrub, syncFork };
