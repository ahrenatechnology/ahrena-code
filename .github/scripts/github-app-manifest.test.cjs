const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");

// Loaded per test, so a missing script fails each criterion on its own.
const app = () => require("./github-app-manifest.cjs");

const DEFINITION = join(__dirname, "..", "apps", "barte-fork-sync.json");
const WORKFLOW = join(__dirname, "..", "workflows", "barte-fork-sync.yml");
const definition = () => app().loadDefinition(DEFINITION);

const APP_ID = 424242;
const SLUG = "barte-fork-sync";
const KEY_LINES = [
  "Zml4dHVyZUtleUxpbmVPbmVUaGF0TXVzdE5ldmVyTGVhaw",
  "c2Vjb25kRml4dHVyZUxpbmVOZXZlclByaW50ZWRFaXRoZXI",
];
const PEM = [
  ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" "),
  ...KEY_LINES,
  ["-----END", "RSA PRIVATE KEY-----"].join(" "),
  "",
].join("\n");
const WEBHOOK_SECRET = "fixture-webhook-secret-0123456789abcdef";
const CLIENT_SECRET = "fixture-client-secret-fedcba9876543210";
const SECRETS = [PEM, ...KEY_LINES, WEBHOOK_SECRET, CLIENT_SECRET];
const CONVERSION = {
  id: APP_ID,
  slug: SLUG,
  client_id: "Iv1.fixture",
  client_secret: CLIENT_SECRET,
  webhook_secret: WEBHOOK_SECRET,
  pem: PEM,
};

const installation = (overrides = {}) => ({
  id: 7,
  app_id: APP_ID,
  repository_selection: "selected",
  permissions: { contents: "write", workflows: "write", metadata: "read" },
  events: [],
  ...overrides,
});

// A fake gh: records every call, answers from the routes below, never starts a process.
function fakeGh({ installations = [installation()], fail = {} } = {}) {
  const calls = [];
  const run = (args, options = {}) => {
    calls.push({ args, input: options.input });
    const line = args.join(" ");
    for (const [needle, stderr] of Object.entries(fail)) {
      if (line.includes(needle)) return { status: 1, stdout: "", stderr };
    }
    if (line.includes("/app-manifests/"))
      return { status: 0, stdout: JSON.stringify(CONVERSION), stderr: "" };
    if (line.includes("/installations")) {
      return {
        status: 0,
        stdout: installations.map((item) => JSON.stringify(item)).join("\n"),
        stderr: "",
      };
    }
    if (line.includes("/actions/variables/"))
      return { status: 0, stdout: `${APP_ID}\n`, stderr: "" };
    return { status: 0, stdout: "", stderr: "" };
  };
  return { calls, run };
}

// Stands in for the person's browser: loads the local page, then lets `callback`
// decide what GitHub's redirect back looks like.
function harness({
  gh = fakeGh(),
  callback = (state) => ({ code: "temporarycode123", state }),
} = {}) {
  const lines = [];
  const opened = [];
  const pages = [];
  const pending = [];
  const visit = async (url) => {
    const page = await (await fetch(url)).text();
    pages.push(page);
    const state = /settings\/apps\/new\?state=([^"&]+)/.exec(page)?.[1];
    const query = new URLSearchParams(callback(state));
    const response = await fetch(`${new URL(url).origin}/callback?${query}`);
    pages.push(`${response.status} ${await response.text()}`);
  };
  const effects = {
    gh: gh.run,
    log: (line) => lines.push(line),
    openBrowser: (url) => {
      opened.push(url);
      if (url.startsWith("http://127.0.0.1:")) pending.push(visit(url));
    },
    randomState: () => "fixturestate0123456789",
    sleep: async () => {},
  };
  const settle = () => Promise.allSettled(pending);
  return { effects, gh, lines, opened, pages, settle };
}

const everythingShown = (run, error) =>
  [
    ...run.lines,
    ...run.opened,
    ...run.pages,
    ...run.gh.calls.flatMap((call) => call.args),
    error ? `${error.message}\n${error.stack}` : "",
  ].join("\n");

function assertNoSecret(text) {
  for (const secret of SECRETS) assert.equal(text.includes(secret), false, "a secret was shown");
}

test("#1278/AC-1 the manifest asks for contents write, workflows write and metadata read, and nothing else", () => {
  const { manifest } = definition();
  assert.deepEqual(manifest.default_permissions, {
    contents: "write",
    workflows: "write",
    metadata: "read",
  });
  assert.deepEqual(manifest.default_events, []);
  assert.equal(manifest.public, false);
  assert.equal(manifest.hook_attributes?.active ?? false, false);
  assert.deepEqual(app().manifestProblems(manifest), []);
});

test("#1278/AC-1 a manifest that grants more, subscribes, is public or has a live webhook is refused", () => {
  const { manifest } = definition();
  const problems = (change) =>
    app()
      .manifestProblems({ ...manifest, ...change })
      .join("\n");
  assert.match(
    problems({ default_permissions: { ...manifest.default_permissions, issues: "write" } }),
    /issues/,
  );
  assert.match(
    problems({ default_permissions: { ...manifest.default_permissions, metadata: "write" } }),
    /metadata/,
  );
  assert.match(problems({ default_events: ["push"] }), /push/);
  assert.match(problems({ public: true }), /public/);
  assert.match(problems({ hook_attributes: { url: "https://example.invalid/hook" } }), /webhook/);
  assert.match(
    problems({ hook_attributes: { url: "https://example.invalid/hook", active: true } }),
    /webhook/,
  );
});

test("#1278/AC-1 create refuses a manifest with a problem before it serves or runs anything", async () => {
  const run = harness();
  const bad = definition();
  bad.manifest = { ...bad.manifest, public: true };
  await assert.rejects(app().create(bad, run.effects), /public/);
  assert.deepEqual(run.opened, []);
  assert.deepEqual(run.gh.calls, []);
});

test("#1278/AC-2 the definition names the variable, secret and repository the workflow reads", () => {
  const workflow = readFileSync(WORKFLOW, "utf8");
  const found = definition();
  assert.deepEqual(
    [...new Set([...workflow.matchAll(/\bvars\.(\w+)/g)].map((match) => match[1]))],
    [found.variable],
  );
  assert.deepEqual(
    [...new Set([...workflow.matchAll(/\bsecrets\.(\w+)/g)].map((match) => match[1]))],
    [found.secret],
  );
  assert.equal(/github\.repository == '([^']+)'/.exec(workflow)?.[1], found.repository);
  assert.equal(found.repository.split("/")[0], found.owner);
  assert.equal(found.variable, "BARTE_FORK_SYNC_APP_ID");
  assert.equal(found.secret, "BARTE_FORK_SYNC_APP_PRIVATE_KEY");
});

test("#1278/AC-2 create posts the manifest to the owner, exchanges the code and stores the id and the key", async () => {
  const run = harness();
  const found = definition();
  const result = await app().create(found, run.effects);
  await run.settle();

  const page = run.pages[0];
  assert.match(
    page,
    /action="https:\/\/github\.com\/organizations\/barte-ai-services\/settings\/apps\/new\?state=fixturestate0123456789"/,
  );
  const posted = JSON.parse(
    /name="manifest" value="([^"]*)"/
      .exec(page)[1]
      .replaceAll("&quot;", '"')
      .replaceAll("&amp;", "&"),
  );
  assert.match(posted.redirect_url, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.deepEqual(
    { ...posted, redirect_url: undefined },
    { ...found.manifest, redirect_url: undefined },
  );

  const calls = run.gh.calls;
  assert.deepEqual(calls[0].args, [
    "api",
    "--method",
    "POST",
    "/app-manifests/temporarycode123/conversions",
  ]);
  const secret = calls.find((call) => call.args[0] === "secret");
  assert.deepEqual(secret.args, ["secret", "set", found.secret, "--repo", found.repository]);
  assert.equal(secret.input, PEM);
  const variable = calls.find((call) => call.args[0] === "variable");
  assert.deepEqual(variable.args, [
    "variable",
    "set",
    found.variable,
    "--repo",
    found.repository,
    "--body",
    String(APP_ID),
  ]);

  assert.equal(run.opened[1], `https://github.com/apps/${SLUG}/installations/new`);
  assert.deepEqual(result, { appId: APP_ID, slug: SLUG, installationId: 7 });
  assert.match(run.lines.join("\n"), /enable the workflow/i);
});

test("#1278/AC-2 create waits until the installation is visible", async () => {
  const gh = fakeGh();
  let listings = 0;
  const run = harness({
    gh: {
      calls: gh.calls,
      run: (args, options) => {
        if (args.join(" ").includes("/installations") && (listings += 1) < 3) {
          gh.calls.push({ args, input: options?.input });
          return { status: 0, stdout: "", stderr: "" };
        }
        return gh.run(args, options);
      },
    },
  });
  await app().create(definition(), run.effects);
  assert.equal(listings, 3);
});

test("#1278/AC-3 a successful create shows no secret and puts none in a command's arguments", async () => {
  const run = harness();
  await app().create(definition(), run.effects);
  await run.settle();
  assertNoSecret(everythingShown(run));
  const withInput = run.gh.calls.filter((call) => call.input !== undefined);
  assert.equal(withInput.length, 1);
  assert.equal(withInput[0].args[0], "secret");
});

for (const [step, needle] of [
  ["storing the key", "secret set"],
  ["storing the id", "variable set"],
  ["reading the installations", "/installations"],
]) {
  test(`#1278/AC-3 a failure while ${step} shows no secret, even when gh echoes one`, async () => {
    const echoed = `rejected: ${PEM} ${WEBHOOK_SECRET} ${CLIENT_SECRET}`;
    const run = harness({ gh: fakeGh({ fail: { [needle]: echoed } }) });
    const error = await app()
      .create(definition(), run.effects)
      .then(
        () => undefined,
        (caught) => caught,
      );
    await run.settle();
    assert.ok(error instanceof Error);
    assert.match(error.message, /rejected/);
    assertNoSecret(everythingShown(run, error));
    assert.equal(error.cause, undefined);
  });
}

test("#1278/AC-3 an unreadable conversion answer is never shown", async () => {
  const gh = fakeGh();
  const run = harness({
    gh: {
      calls: gh.calls,
      run: (args, options) =>
        args.join(" ").includes("/app-manifests/")
          ? { status: 0, stdout: `not json ${PEM} ${CLIENT_SECRET}`, stderr: "" }
          : gh.run(args, options),
    },
  });
  const error = await app()
    .create(definition(), run.effects)
    .catch((caught) => caught);
  await run.settle();
  assert.ok(error instanceof Error);
  assertNoSecret(everythingShown(run, error));
});

test("#1278/AC-3 the script writes no file and passes the key on standard input only", () => {
  const source = readFileSync(join(__dirname, "github-app-manifest.cjs"), "utf8");
  assert.deepEqual(
    /const \{([^}]*)\} = require\("node:fs"\)/.exec(source)?.[1].trim(),
    "readFileSync",
  );
  assert.doesNotMatch(
    source,
    /writeFile|appendFile|createWriteStream|mkdtemp|console\.(log|error)\([^)]*pem/,
  );
});

test("#1278/AC-4 check passes when the live installation equals the manifest", async () => {
  const gh = fakeGh();
  const lines = [];
  const found = definition();
  const result = await app().check(found, { gh: gh.run, log: (line) => lines.push(line) });
  assert.deepEqual(result.differences, []);
  assert.deepEqual(gh.calls[0].args.slice(0, 2), [
    "api",
    `/repos/${found.repository}/actions/variables/${found.variable}`,
  ]);
  assert.ok(gh.calls[1].args.some((arg) => arg.startsWith(`/orgs/${found.owner}/installations`)));
  assert.ok(gh.calls.every((call) => !call.args.includes("--method")));
});

test("#1278/AC-4 check names each difference between the live installation and the manifest", async () => {
  const differences = async (overrides) => {
    const gh = fakeGh({ installations: [installation({ app_id: 1 }), installation(overrides)] });
    return (await app().check(definition(), { gh: gh.run, log: () => {} })).differences.join("\n");
  };
  assert.match(
    await differences({
      permissions: { contents: "write", workflows: "write", metadata: "read", issues: "write" },
    }),
    /issues/,
  );
  assert.match(
    await differences({ permissions: { contents: "read", workflows: "write", metadata: "read" } }),
    /contents.*write.*read|contents.*read.*write/,
  );
  assert.match(
    await differences({ permissions: { contents: "write", metadata: "read" } }),
    /workflows/,
  );
  assert.match(await differences({ events: ["push"] }), /push/);
  const several = await differences({
    permissions: { contents: "write", metadata: "read", issues: "read" },
    events: ["push"],
  });
  assert.equal(several.split("\n").length, 3);
});

test("#1278/AC-4 check fails when the App is not installed, and the command exits non-zero", async () => {
  const gh = fakeGh({ installations: [installation({ app_id: 1 })] });
  const lines = [];
  const effects = { gh: gh.run, log: (line) => lines.push(line) };
  assert.match((await app().check(definition(), effects)).differences.join("\n"), /not installed/);
  assert.equal(await app().main(["check", DEFINITION], effects), 1);
  assert.equal(await app().main(["check", DEFINITION], { gh: fakeGh().run, log: () => {} }), 0);
});

test("#1278/AC-5 a callback whose state does not match is refused and exchanges nothing", async () => {
  for (const callback of [
    () => ({ code: "temporarycode123", state: "someoneelse" }),
    () => ({ code: "temporarycode123" }),
  ]) {
    const run = harness({ callback });
    await assert.rejects(app().create(definition(), run.effects), /state/);
    await run.settle();
    assert.match(run.pages[1], /^400 /);
    assert.deepEqual(run.gh.calls, []);
    assert.equal(run.opened.length, 1);
  }
});

test("#1278/AC-5 a callback code that is not a plain token is refused and exchanges nothing", async () => {
  const run = harness({ callback: (state) => ({ code: "../../user", state }) });
  await assert.rejects(app().create(definition(), run.effects), /code/);
  await run.settle();
  assert.deepEqual(run.gh.calls, []);
});

test("the browser opens with open on macOS and xdg-open elsewhere", () => {
  assert.equal(app().browserCommand("darwin"), "open");
  assert.equal(app().browserCommand("linux"), "xdg-open");
});
