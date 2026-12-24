import * as Schema from "effect/Schema";

export class GitHubApiPathRefusedError extends Schema.TaggedError<GitHubApiPathRefusedError>()(
  "GitHubApiPathRefusedError",
  {},
) {
  override get message(): string {
    return 'path must be /repos/{owner}/{repo}/..., /orgs/{org}/teams or /rate_limit (never secret-scanning or hooks under a repository, which carry secrets), written plainly: no host, query, fragment, "..", "%" or backslash. Pass query parameters in query.';
  }
}

export interface AllowedApiPath {
  /** Encoded, relative to the API root, without a query. */
  readonly path: string;
  /** `owner/name`, when the path is inside one. */
  readonly repository: string | null;
}

const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const NAME = /^[A-Za-z0-9_.-]+$/;
// Their responses carry live secrets, or URLs that are themselves credentials.
const SECRET_BEARING = new Set(["secret-scanning", "hooks"]);
// Control characters and everything that changes how a URL is split.
const UNSAFE = /[\u0000-\u001f\u007f%?#\\]/;

/** Allow-list for `github_api_read`: null for anything not plainly inside it. */
export function allowedApiPath(input: string): AllowedApiPath | null {
  if (!input.startsWith("/") || UNSAFE.test(input)) return null;
  const segments = input.slice(1).replace(/\/$/, "").split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return null;
  }
  const [root, first = "", second = "", third = ""] = segments;
  const path = segments.map(encodeURIComponent).join("/");
  if (root === "rate_limit" && segments.length === 1) return { path, repository: null };
  if (root === "orgs" && OWNER.test(first) && second === "teams" && segments.length === 3) {
    return { path, repository: null };
  }
  if (
    root === "repos" &&
    OWNER.test(first) &&
    NAME.test(second) &&
    !SECRET_BEARING.has(third.toLowerCase())
  ) {
    return { path, repository: `${first}/${second}` };
  }
  return null;
}
