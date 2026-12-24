// Decides the mechanical part of docs/internals/03_providers.md#capability-parity-across-providers.
const { execFileSync } = require("node:child_process");

const PROVIDERS = [
  "claude",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "antigravity",
  "kiro",
  "pi",
  "muse",
  "fx",
  "acp",
];

const NEUTRAL_PACKAGES = new Set(["provider-core", "provider-testing"]);
const TEST_FILE = /\.(test|testkit)\.[cm]?[jt]sx?$/;
const ISSUE_REF = /(^|[^\w&])#\d+\b|\/issues\/\d+\b/;
const GAP_WORDS =
  /\b(not supported|unsupported|no support|lacks?|cannot|can't|only|gap|left out|skipped)\b/i;

const names = PROVIDERS.join("|");
const PROVIDER_ONLY = new RegExp(
  `\\b(?:${names})(?:[ -]code)?[ -]only\\b|\\bonly (?:on |for |in |with |via )?(?:the )?(?:${names})\\b`,
  "i",
);

function providerNamedBasename(basename) {
  return PROVIDERS.some((name) => {
    const head = basename.slice(0, name.length);
    if (head.toLowerCase() !== name) return false;
    const next = basename.charAt(name.length);
    return next === "" || /[A-Z0-9_.-]/.test(next);
  });
}

function isProviderSpecificPath(path) {
  const basename = path.split("/").pop() ?? "";
  if (TEST_FILE.test(basename)) return false;
  const pkg = /^packages\/(provider-[^/]+)\//.exec(path);
  if (pkg) return !NEUTRAL_PACKAGES.has(pkg[1]) && !path.startsWith("packages/secret-provider");
  if (!path.startsWith("apps/server/src/")) return false;
  return providerNamedBasename(basename);
}

function providersSection(body) {
  const text = (body ?? "").replace(/<!--[\s\S]*?-->/g, "");
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => /^#{2,3}\s+providers\s*$/i.test(line.trim()));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^#{1,3}\s/.test(line.trim()));
  return (end === -1 ? rest : rest.slice(0, end)).map((line) => line.trim()).filter(Boolean);
}

function evaluate({ changedFiles = [], commitMessages = [], title = "", body = "" }) {
  const reasons = [];
  const providerFiles = changedFiles.filter(isProviderSpecificPath);
  if (providerFiles.length > 0) {
    reasons.push(`changes provider-named files: ${providerFiles.join(", ")}`);
  }
  const claims = [title, body, ...commitMessages]
    .flatMap((text) => (text ?? "").split(/\r?\n/))
    .filter((line) => PROVIDER_ONLY.test(line));
  if (claims.length > 0) {
    reasons.push(`declares a provider-only capability: "${claims[0].trim()}"`);
  }
  if (reasons.length === 0) return { triggered: false, reasons, errors: [] };

  const errors = [];
  const section = providersSection(body);
  if (section === null || section.length === 0) {
    errors.push(
      "The PR body has no filled-in `## Providers` section. Say which providers the change covers, and for each one it leaves out, why and the follow-up issue.",
    );
    return { triggered: true, reasons, errors };
  }
  const gaps = section.filter((line) => GAP_WORDS.test(line) || PROVIDER_ONLY.test(line));
  for (const line of gaps.filter((gap) => !ISSUE_REF.test(gap))) {
    errors.push(`This provider gap links no follow-up issue: "${line}"`);
  }
  if (claims.length > 0 && gaps.length === 0) {
    errors.push(
      "The change says a capability is for one provider only, but `## Providers` names no gap. Name each provider left out, why it cannot support the capability, and its follow-up issue.",
    );
  }
  return { triggered: true, reasons, errors };
}

function git(args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function main() {
  const { BASE_SHA: base, HEAD_SHA: head } = process.env;
  if (!base || !head) throw new Error("BASE_SHA and HEAD_SHA are required");
  const changedFiles = git(["diff", "--name-only", `${base}...${head}`])
    .split("\n")
    .filter(Boolean);
  const commitMessages = git(["log", "--format=%B%x00", `${base}..${head}`]).split("\0");
  const result = evaluate({
    changedFiles,
    commitMessages,
    title: process.env.PR_TITLE ?? "",
    body: process.env.PR_BODY ?? "",
  });
  if (!result.triggered) {
    console.log("Provider parity: no provider-specific change.");
    return;
  }
  console.log(`Provider parity applies: ${result.reasons.join("; ")}.`);
  if (result.errors.length === 0) {
    console.log("Provider parity: the `## Providers` section declares coverage and gaps.");
    return;
  }
  for (const error of result.errors) console.error(`::error::${error}`);
  console.error(
    "See docs/internals/03_providers.md#capability-parity-across-providers. Edit the PR body to re-run this check.",
  );
  process.exitCode = 1;
}

module.exports = { evaluate, isProviderSpecificPath, providersSection };

if (require.main === module) main();
