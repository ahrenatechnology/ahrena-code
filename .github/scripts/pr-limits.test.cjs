const assert = require("node:assert/strict");
const { join } = require("node:path");
const { test } = require("node:test");

const { openLimitEvent, sweepOpenLimit } = require("./pr-limits.cjs");

const HOUR_MS = 60 * 60 * 1000;
const NOW = Date.parse("2026-12-26T12:00:00Z");
const at = (hoursAgo) => new Date(NOW - hoursAgo * HOUR_MS).toISOString();

const node = ({ number, author = "outsider", bot = false, created, reopened, labels = [] }) => ({
  number,
  createdAt: at(created),
  author: { __typename: bot ? "Bot" : "User", login: author },
  labels: { nodes: labels.map((name) => ({ name })) },
  timelineItems: {
    nodes: reopened ? [{ createdAt: at(reopened.hoursAgo), actor: { login: reopened.by } }] : [],
  },
});

test("a PR counts as opened by its author, or as reopened by whoever reopened it inside the window", () => {
  const since = NOW - 3 * HOUR_MS;
  assert.deepEqual(openLimitEvent(node({ number: 1, created: 1 }), since), {
    reopened: false,
    sender: "outsider",
  });
  assert.deepEqual(
    openLimitEvent(
      node({ number: 2, created: 1, reopened: { hoursAgo: 0.5, by: "maintainer" } }),
      since,
    ),
    { reopened: true, sender: "maintainer" },
  );
  assert.deepEqual(
    openLimitEvent(
      node({ number: 3, created: 48, reopened: { hoursAgo: 2, by: "outsider" } }),
      since,
    ),
    { reopened: true, sender: "outsider" },
  );
  assert.equal(openLimitEvent(node({ number: 4, created: 48 }), since), null);
  assert.equal(
    openLimitEvent(
      node({ number: 5, created: 48, reopened: { hoursAgo: 24, by: "outsider" } }),
      since,
    ),
    null,
  );
});

async function runSweep(nodes, { dryRun = false, others = 3 } = {}) {
  const closed = [];
  const queries = [];
  const github = {
    async graphql(query, variables) {
      queries.push(variables.q);
      if (query.includes("timelineItems")) {
        return { search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } };
      }
      const author = /author:(\S+)/.exec(variables.q)[1];
      const own = nodes.filter((candidate) => candidate.author.login === author);
      const older = Array.from({ length: others }, (_, index) => ({ number: index + 1 }));
      return { search: { nodes: [...older, ...own.map(({ number }) => ({ number }))] } };
    },
    rest: {
      repos: { getCollaboratorPermissionLevel: async () => ({ data: { permission: "read" } }) },
      issues: { createComment: async ({ issue_number }) => closed.push(issue_number) },
      pulls: { update: async () => {} },
    },
  };
  const core = { info() {}, notice() {} };
  const cwd = process.cwd();
  process.chdir(join(__dirname, "..", ".."));
  try {
    const checked = await sweepOpenLimit({
      github,
      context: { repo: { owner: "example", repo: "app" } },
      core,
      dryRun,
      now: NOW,
    });
    return { checked, closed, queries };
  } finally {
    process.chdir(cwd);
  }
}

test("the hourly sweep closes a recent PR over the limit and leaves the rest alone", async () => {
  const result = await runSweep([
    node({ number: 100, created: 1 }),
    node({ number: 101, created: 2, labels: ["triage:keep-open"] }),
    node({ number: 102, created: 1, bot: true, author: "renovate" }),
    node({ number: 103, created: 1, reopened: { hoursAgo: 0.5, by: "maintainer" } }),
    node({ number: 104, created: 72 }),
  ]);
  assert.deepEqual(result.closed, [100]);
  assert.equal(result.checked, 4);
  assert.match(
    result.queries[0],
    /^repo:example\/app is:pr is:open updated:>=2026-12-26T09:00:00Z /,
  );
});

test("a dry run of the hourly sweep closes nothing", async () => {
  const result = await runSweep([node({ number: 100, created: 1 })], { dryRun: true });
  assert.deepEqual(result.closed, []);
  assert.equal(result.checked, 1);
});

test("a recent PR under the limit stays open", async () => {
  const result = await runSweep([node({ number: 100, created: 1 })], { others: 2 });
  assert.deepEqual(result.closed, []);
});
