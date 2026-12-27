/** The built-in workflows a person can start here; the others take lists the screen has no form for. */
export type BuiltInStartForm = "develop-issue" | "review-change";

export function startFormOf(workflow: string): BuiltInStartForm | null {
  // The former name of develop-issue, which an older server still lists.
  if (workflow === "deliver-issue") return "develop-issue";
  return workflow === "develop-issue" || workflow === "review-change" ? workflow : null;
}

export interface StartFields {
  readonly project: string;
  readonly request: string;
  readonly pullRequest: string;
  readonly base: string;
}

/** What the server takes for a web address in a payload. */
const WEB_ADDRESS = /^https?:\/\/\S+$/;

export type StartPayload = Readonly<Record<string, string>>;

/** The payload the form holds, or nothing while something it needs is missing. */
export function startPayloadOf(form: BuiltInStartForm, fields: StartFields): StartPayload | null {
  const project = fields.project;
  if (project === "") return null;
  if (form === "review-change") {
    const pullRequest = fields.pullRequest.trim();
    return WEB_ADDRESS.test(pullRequest) ? { project, pullRequest } : null;
  }
  const request = fields.request.trim();
  const base = fields.base.trim();
  if (request === "") return null;
  return base === "" ? { project, request } : { project, request, base };
}

/** The key a start goes out with, and what it was made for. */
export interface StartKey {
  readonly signature: string;
  readonly key: string;
}

/** The same request keeps its key, so sending it again after a lost reply starts nothing new. */
export function startKeyFor(
  previous: StartKey | null,
  workflow: string,
  payload: StartPayload,
  mint: () => string,
): StartKey {
  const signature = JSON.stringify([workflow, payload]);
  return previous?.signature === signature ? previous : { signature, key: mint() };
}
