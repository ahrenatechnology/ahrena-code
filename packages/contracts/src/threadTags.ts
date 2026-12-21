import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const THREAD_TAG_MAX_LENGTH = 64;

const CONTROL_CHARACTER = /\p{Cc}/u;

/** Tags match by exact spelling and case after trimming. */
export const ThreadTag = TrimmedNonEmptyString.check(
  Schema.isMaxLength(THREAD_TAG_MAX_LENGTH),
  Schema.makeFilter((value) =>
    CONTROL_CHARACTER.test(value) ? "A thread tag must be a single line of text." : true,
  ),
);
export type ThreadTag = typeof ThreadTag.Type;

/** Tags read back from storage or a peer. Lenient so a later tag rule never fails a whole thread. */
export const StoredThreadTags = Schema.Array(Schema.String).pipe(
  Schema.catchDecoding(() => Effect.succeedSome([])),
);

/** Why a trimmed, non-empty tag fails `ThreadTag`, for editors that say so before sending. */
export function threadTagProblem(value: string): "too-long" | "multiline" | null {
  if (value.length > THREAD_TAG_MAX_LENGTH) return "too-long";
  return CONTROL_CHARACTER.test(value) ? "multiline" : null;
}
