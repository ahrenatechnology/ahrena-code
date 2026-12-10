import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const Stamp = {
  clock: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: 1_000_000_000 }),
  ),
  actor: TrimmedNonEmptyString,
};
export const ChatGroupSyncState = Schema.Struct({
  groups: Schema.Record(
    TrimmedNonEmptyString,
    Schema.Struct({
      ...Stamp,
      name: TrimmedNonEmptyString,
      deleted: Schema.Boolean,
      order: Schema.Number,
    }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  chats: Schema.Record(
    TrimmedNonEmptyString,
    Schema.Struct({
      ...Stamp,
      groupId: Schema.NullOr(TrimmedNonEmptyString),
    }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed({}))),
});
export type ChatGroupSyncState = typeof ChatGroupSyncState.Type;
export const EMPTY_CHAT_GROUP_STATE: ChatGroupSyncState = { groups: {}, chats: {} };
export const ChatGroupMutation = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("create"),
    groupId: TrimmedNonEmptyString,
    name: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal("rename"),
    groupId: TrimmedNonEmptyString,
    name: TrimmedNonEmptyString,
  }),
  Schema.Struct({ action: Schema.Literal("remove"), groupId: TrimmedNonEmptyString }),
  Schema.Struct({
    action: Schema.Literal("move"),
    groupId: Schema.NullOr(TrimmedNonEmptyString),
    threadKeys: Schema.Array(TrimmedNonEmptyString),
  }),
]);
export type ChatGroupMutation = typeof ChatGroupMutation.Type;
export const ChatGroupMcpMutation = Schema.Union([
  ChatGroupMutation.members[0],
  ChatGroupMutation.members[1],
  ChatGroupMutation.members[2],
  Schema.Struct({
    action: Schema.Literal("move"),
    groupId: Schema.NullOr(TrimmedNonEmptyString),
    threadIds: Schema.Array(ThreadId),
  }),
]);
export const ChatGroupListResult = Schema.Struct({
  groups: Schema.Array(
    Schema.Struct({
      id: TrimmedNonEmptyString,
      name: TrimmedNonEmptyString,
      threadIds: Schema.Array(ThreadId),
    }),
  ),
});
