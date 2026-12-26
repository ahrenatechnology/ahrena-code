import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Whose Argos review budget a person reopens. */
export const ArgosRoundsResetInput = Schema.Struct({
  /** `owner/name`, as the remote names it. */
  repository: TrimmedNonEmptyString.check(Schema.isPattern(/^[\w.-]+(\/[\w.-]+)+$/)),
  branch: TrimmedNonEmptyString,
});
export type ArgosRoundsResetInput = typeof ArgosRoundsResetInput.Type;

export class ArgosRoundsRequestError extends Schema.TaggedError<ArgosRoundsRequestError>()(
  "ArgosRoundsRequestError",
  { message: Schema.String },
) {}
