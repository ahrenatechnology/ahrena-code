import * as Schema from "effect/Schema";

import {
  CommandId,
  IsoDateTime,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ThreadLinkedPullRequest } from "./threadPullRequest.ts";
import { StoredThreadTags, ThreadTag } from "./threadTags.ts";
import { ThreadTitleRegeneration } from "./threadTitle.ts";

export function hasOnlyPairedSurrogates(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const nextCodeUnit = value.charCodeAt(index + 1);
      if (index + 1 >= value.length || nextCodeUnit < 0xdc00 || nextCodeUnit > 0xdfff) {
        return false;
      }
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

const ThreadMetadataTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(512)).annotate({
  description: "New concise display title. Required only when action is rename.",
});

const ThreadMetadataClientRequestId = TrimmedNonEmptyString.check(Schema.isMaxLength(256))
  .check(
    Schema.makeFilter((value) =>
      hasOnlyPairedSurrogates(value)
        ? true
        : "clientRequestId must contain valid paired Unicode surrogates.",
    ),
  )
  .annotate({ description: "Stable idempotency key to reuse when retrying this mutation." });

export const ThreadMetadataMcpAction = Schema.Literals([
  "rename",
  "regenerate_title",
  "update_tags",
]);
export type ThreadMetadataMcpAction = typeof ThreadMetadataMcpAction.Type;

const ThreadMetadataTag = ThreadTag.check(
  Schema.makeFilter((value) =>
    hasOnlyPairedSurrogates(value) ? true : "A tag must contain valid paired Unicode surrogates.",
  ),
);

/** Bounds the commands one call dispatches. */
const ThreadMetadataTagList = Schema.Array(ThreadMetadataTag).check(Schema.isMaxLength(16));

const ThreadMetadataTagsChange = Schema.Struct({
  add: Schema.optional(ThreadMetadataTagList),
  remove: Schema.optional(ThreadMetadataTagList),
}).annotate({
  description:
    "Tags to add and remove, matched by exact spelling and case. Required only when action is update_tags.",
});

export const ThreadMetadataMcpUpdateInput = Schema.Struct({
  threadId: Schema.optional(ThreadId),
  action: ThreadMetadataMcpAction,
  title: Schema.optional(ThreadMetadataTitle),
  tags: Schema.optional(ThreadMetadataTagsChange),
  clientRequestId: Schema.optional(ThreadMetadataClientRequestId),
}).check(
  Schema.makeFilter((input) => {
    if ((input.action === "rename") !== (input.title !== undefined)) {
      return "rename requires title; the other actions do not accept one.";
    }
    if ((input.action === "update_tags") !== (input.tags !== undefined)) {
      return "update_tags requires tags; the other actions do not accept them.";
    }
    if (input.tags === undefined) return true;
    const added = new Set(input.tags.add);
    const removed = input.tags.remove ?? [];
    if (added.size === 0 && removed.length === 0) {
      return "update_tags needs at least one tag in tags.add or tags.remove.";
    }
    const both = removed.find((tag) => added.has(tag));
    return both === undefined
      ? true
      : `Tag "${both}" is in both tags.add and tags.remove. Send it in only one.`;
  }),
);
export type ThreadMetadataMcpUpdateInput = typeof ThreadMetadataMcpUpdateInput.Type;

export const ThreadMetadataMcpUpdateResult = Schema.Struct({
  threadId: ThreadId,
  action: ThreadMetadataMcpAction,
  commandId: CommandId,
  sequence: NonNegativeInt,
  title: Schema.String,
  titleRegeneration: Schema.NullOr(ThreadTitleRegeneration),
  /** The thread's tags after the call. Absent from a linked environment older than this field. */
  tags: Schema.optional(StoredThreadTags),
  linkedPullRequest: Schema.NullOr(ThreadLinkedPullRequest),
  updatedAt: IsoDateTime,
});
export type ThreadMetadataMcpUpdateResult = typeof ThreadMetadataMcpUpdateResult.Type;
