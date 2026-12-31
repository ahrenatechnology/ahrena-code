const { spawn, spawnSync } = require("node:child_process");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { platform } = require("node:os");

const ALLOWED_PERMISSIONS = { contents: "write", workflows: "write", metadata: "read" };
const CONVERSION_SECRETS = ["pem", "webhook_secret", "client_secret"];

function loadDefinition(path) {
  const definition = JSON.parse(readFileSync(path, "utf8"));
  const shapes = {
    owner: /^[A-Za-z0-9-]+$/,
    repository: /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/,
    variable: /^[A-Z_][A-Z0-9_]*$/,
    secret: /^[A-Z_][A-Z0-9_]*$/,
  };
  for (const [key, shape] of Object.entries(shapes)) {
    if (typeof definition[key] !== "string" || !shape.test(definition[key])) {
      throw new Error(`${path}: "${key}" is missing or not a valid name`);
    }
  }
  if (!definition.manifest || typeof definition.manifest !== "object") {
    throw new Error(`${path}: "manifest" is missing`);
  }
  return definition;
}

// What an App created here may ask for. create refuses a manifest that asks for more.
function manifestProblems(manifest) {
  const problems = [];
  const permissions = manifest.default_permissions ?? {};
  for (const [name, level] of Object.entries(permissions)) {
    if (ALLOWED_PERMISSIONS[name] !== level) {
      problems.push(
        `the manifest grants ${name}: ${level}, which is beyond ${describe(ALLOWED_PERMISSIONS)}`,
      );
    }
  }
  for (const event of manifest.default_events ?? []) {
    problems.push(`the manifest subscribes to the event ${event}`);
  }
  if (manifest.public !== false) problems.push("the manifest is public; it must say public: false");
  if (manifest.hook_attributes && manifest.hook_attributes.active !== false) {
    problems.push("the manifest declares a live webhook; hook_attributes must say active: false");
  }
  if (typeof manifest.url !== "string") problems.push("the manifest has no url");
  return problems;
}

const describe = (permissions) =>
  Object.entries(permissions)
    .map(([name, level]) => `${name}: ${level}`)
    .join(", ") || "nothing";

function comparePermissions(manifest, installation) {
  const differences = [];
  const wanted = manifest.default_permissions ?? {};
  const live = installation.permissions ?? {};
  for (const name of [...new Set([...Object.keys(wanted), ...Object.keys(live)])].sort()) {
    if (wanted[name] === live[name]) continue;
    if (live[name] === undefined)
      differences.push(
        `permission ${name}: the manifest says ${wanted[name]}, the installation does not have it`,
      );
    else if (wanted[name] === undefined)
      differences.push(
        `permission ${name}: the installation has ${live[name]}, the manifest does not grant it`,
      );
    else
      differences.push(
        `permission ${name}: the manifest says ${wanted[name]}, the installation has ${live[name]}`,
      );
  }
  const wantedEvents = new Set(manifest.default_events ?? []);
  const liveEvents = new Set(installation.events ?? []);
  for (const event of [...liveEvents].sort()) {
    if (!wantedEvents.has(event))
      differences.push(`event ${event}: the installation subscribes to it, the manifest does not`);
  }
  for (const event of [...wantedEvents].sort()) {
    if (!liveEvents.has(event))
      differences.push(`event ${event}: the manifest subscribes to it, the installation does not`);
  }
  return differences;
}

// The private key arrives as one value; gh may echo a single line of it.
function secretsOf(conversion) {
  const values = CONVERSION_SECRETS.map((key) => conversion?.[key]).filter(
    (value) => typeof value === "string" && value,
  );
  const lines = values.flatMap((value) => value.split(/\r?\n/)).filter((line) => line.length >= 16);
  return [...new Set([...values, ...lines])].sort((left, right) => right.length - left.length);
}

function scrub(text, secrets) {
  let clean = String(text);
  for (const secret of secrets) clean = clean.replaceAll(secret, "***");
  return clean;
}

const escapeAttribute = (text) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

function formPage({ owner, manifest, state }) {
  const action = `https://github.com/organizations/${owner}/settings/apps/new?state=${encodeURIComponent(state)}`;
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Create the GitHub App</title></head>
<body onload="document.forms[0].submit()">
<form action="${escapeAttribute(action)}" method="post">
<input type="hidden" name="manifest" value="${escapeAttribute(JSON.stringify(manifest))}">
<p>Sending the App's definition to GitHub. If nothing happens, press the button.</p>
<button type="submit">Continue to GitHub</button>
</form>
</body>
</html>
`;
}

const sameText = (left, right) => {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
};

// Serves the form on 127.0.0.1 and resolves with the temporary code GitHub sends back.
function receiveCode({ definition, state, port, timeoutMs, onListening }) {
  return new Promise((resolve, reject) => {
    let origin = "";
    const finish = (response, status, text, settle) => {
      response.writeHead(status, {
        "content-type": "text/plain; charset=utf-8",
        connection: "close",
      });
      response.end(`${text}\n`, () => {
        clearTimeout(timer);
        server.close();
        server.closeAllConnections();
        settle();
      });
    };
    const server = createServer((request, response) => {
      const url = new URL(request.url, origin);
      if (request.headers.host !== new URL(origin).host) {
        response.writeHead(400).end();
        return;
      }
      if (request.method === "GET" && url.pathname === "/") {
        const manifest = { ...definition.manifest, redirect_url: `${origin}/callback` };
        response.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        });
        response.end(formPage({ owner: definition.owner, manifest, state }));
        return;
      }
      if (request.method !== "GET" || url.pathname !== "/callback") {
        response.writeHead(404).end();
        return;
      }
      const code = url.searchParams.get("code") ?? "";
      if (!sameText(url.searchParams.get("state") ?? "", state)) {
        const refusal = "the callback's state does not match this run; nothing was exchanged";
        finish(response, 400, `Refused: ${refusal}. Run the command again.`, () =>
          reject(new Error(refusal)),
        );
      } else if (!/^[A-Za-z0-9_-]+$/.test(code)) {
        const refusal = "the callback carried no usable code; nothing was exchanged";
        finish(response, 400, `Refused: ${refusal}. Run the command again.`, () =>
          reject(new Error(refusal)),
        );
      } else {
        finish(
          response,
          200,
          "The App was created. Go back to the terminal; you can close this tab.",
          () => resolve(code),
        );
      }
    });
    const timer = setTimeout(() => {
      server.close();
      server.closeAllConnections();
      reject(
        new Error(
          "no answer from GitHub within the hour its temporary code lasts; run the command again",
        ),
      );
    }, timeoutMs);
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      origin = `http://127.0.0.1:${server.address().port}`;
      onListening(`${origin}/`);
    });
  });
}

function runGh(args, { input } = {}) {
  const result = spawnSync("gh", args, { encoding: "utf8", input, maxBuffer: 16 * 1024 * 1024 });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.error ? String(result.error.message) : (result.stderr ?? ""),
  };
}

const browserCommand = (platform) => (platform === "darwin" ? "open" : "xdg-open");

function openBrowser(url) {
  const child = spawn(browserCommand(platform()), [url], { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

const defaultEffects = () => ({
  gh: runGh,
  openBrowser,
  log: (line) => console.log(line),
  randomState: () => randomBytes(24).toString("hex"),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  port: 0,
  callbackTimeoutMs: 60 * 60 * 1000,
  pollMs: 5000,
  installTimeoutMs: 15 * 60 * 1000,
});

async function gh(effects, what, args, options, hint) {
  const result = await effects.gh(args, options);
  if (result.status !== 0) {
    const reason = String(result.stderr).trim() || "gh gave no reason";
    throw new Error(`${what} failed: ${reason}${hint ? `\n${hint}` : ""}`);
  }
  return result.stdout;
}

async function findInstallation(effects, owner, appId) {
  const out = await gh(
    effects,
    `listing the Apps installed in ${owner} (it needs an owner of the organisation)`,
    [
      "api",
      "--paginate",
      `/orgs/${owner}/installations?per_page=100`,
      "--jq",
      ".installations[] | {id, app_id, repository_selection, permissions, events}",
    ],
  );
  return out
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line))
    .find((item) => item.app_id === appId);
}

async function create(definition, overrides = {}) {
  const effects = { ...defaultEffects(), ...overrides };
  const { owner, repository, variable, secret, manifest } = definition;
  const problems = manifestProblems(manifest);
  if (problems.length > 0) throw new Error(`refusing to create the App: ${problems.join("; ")}`);

  const state = effects.randomState();
  const code = await receiveCode({
    definition,
    state,
    port: effects.port,
    timeoutMs: effects.callbackTimeoutMs,
    onListening: (url) => {
      effects.log(
        `Opening ${url} in your browser. If it does not open, paste that address into it.`,
      );
      effects.log(
        `GitHub will show a page to create the App "${manifest.name}" in ${owner}, asking for ${describe(manifest.default_permissions)}.`,
      );
      effects.log("Press the green button that creates the App, then come back here.");
      effects.openBrowser(url);
    },
  });

  // From here the answer holds the App's secrets: it stays in memory and every message is scrubbed.
  let secrets = [];
  const exchangeAndStore = async () => {
    const answer = await gh(effects, "exchanging GitHub's temporary code", [
      "api",
      "--method",
      "POST",
      `/app-manifests/${code}/conversions`,
    ]);
    let conversion;
    try {
      conversion = JSON.parse(answer);
    } catch {
      throw new Error("GitHub's answer to the exchange could not be read; nothing was stored");
    }
    secrets = secretsOf(conversion);
    const { id, slug, pem } = conversion;
    if (
      !Number.isInteger(id) ||
      typeof slug !== "string" ||
      !/^[a-z0-9-]+$/.test(slug) ||
      typeof pem !== "string" ||
      !pem
    ) {
      throw new Error(
        "GitHub's answer to the exchange has no App id, name or private key; nothing was stored",
      );
    }
    effects.log(`Created the App ${slug} (id ${id}).`);
    const recover = `The App exists but its key is now lost: open https://github.com/organizations/${owner}/settings/apps/${slug}, delete the App there, and run this again.`;
    await gh(
      effects,
      `storing the secret ${secret} in ${repository}`,
      ["secret", "set", secret, "--repo", repository],
      { input: pem },
      recover,
    );
    effects.log(`Stored the private key as the secret ${secret} in ${repository}.`);
    await gh(
      effects,
      `storing the variable ${variable} in ${repository} (set it by hand to ${id})`,
      ["variable", "set", variable, "--repo", repository, "--body", String(id)],
    );
    effects.log(`Stored the App id as the variable ${variable} in ${repository}.`);

    const install = `https://github.com/apps/${slug}/installations/new`;
    effects.log(`Opening ${install} in your browser.`);
    effects.log(
      `Choose ${owner}, then "Only select repositories", pick ${repository} alone, and press Install.`,
    );
    effects.openBrowser(install);
    effects.log("Waiting until the installation shows up...");
    let installation;
    for (
      let waited = 0;
      !(installation = await findInstallation(effects, owner, id));
      waited += effects.pollMs
    ) {
      if (waited >= effects.installTimeoutMs) {
        throw new Error(
          `the App is created and its id and key are stored, but it is still not installed in ${owner}; install it at ${install}`,
        );
      }
      await effects.sleep(effects.pollMs);
    }
    if (installation.repository_selection !== "selected") {
      effects.log(
        `Warning: the App is installed on every repository of ${owner}. Change it to ${repository} alone in the installation's settings.`,
      );
    }
    effects.log(`Done: the App ${slug} is installed in ${owner}.`);
    effects.log(
      `What remains: enable the workflow that uses it in ${repository} (Actions tab), and run it once.`,
    );
    return { appId: id, slug, installationId: installation.id };
  };
  const outcome = await exchangeAndStore().then(
    (value) => ({ value }),
    (error) => ({ failure: scrub(error.message, secrets) }),
  );
  if (outcome.failure !== undefined) throw new Error(outcome.failure);
  return outcome.value;
}

async function check(definition, overrides = {}) {
  const effects = { ...defaultEffects(), ...overrides };
  const { owner, repository, variable, manifest } = definition;
  const value = await gh(effects, `reading the variable ${variable} of ${repository}`, [
    "api",
    `/repos/${repository}/actions/variables/${variable}`,
    "--jq",
    ".value",
  ]);
  const appId = Number(value.trim());
  if (!Number.isInteger(appId) || appId <= 0)
    throw new Error(`the variable ${variable} of ${repository} does not hold an App id`);
  const installation = await findInstallation(effects, owner, appId);
  const differences = installation
    ? comparePermissions(manifest, installation)
    : [`the App with id ${appId} is not installed in ${owner}`];
  if (differences.length === 0) {
    effects.log(
      `The installation of the App ${appId} in ${owner} matches the manifest: ${describe(manifest.default_permissions)}, no events.`,
    );
  } else {
    effects.log(`The installation of the App ${appId} in ${owner} differs from the manifest:`);
    for (const difference of differences) effects.log(`- ${difference}`);
  }
  return { appId, differences };
}

async function main(argv, overrides = {}) {
  const log = overrides.log ?? ((line) => console.error(line));
  const [mode, path] = argv;
  if (!["create", "check"].includes(mode) || !path) {
    log("Usage: node .github/scripts/github-app-manifest.cjs <create|check> <definition.json>");
    return 2;
  }
  try {
    const definition = loadDefinition(path);
    if (mode === "create") {
      await create(definition, overrides);
      return 0;
    }
    return (await check(definition, overrides)).differences.length === 0 ? 0 : 1;
  } catch (error) {
    log(`Failed: ${error.message}`);
    return 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((status) => {
    process.exitCode = status;
  });
}

module.exports = {
  browserCommand,
  check,
  comparePermissions,
  create,
  formPage,
  loadDefinition,
  main,
  manifestProblems,
  scrub,
  secretsOf,
};
