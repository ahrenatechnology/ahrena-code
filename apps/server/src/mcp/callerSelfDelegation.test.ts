import { MessageId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { forwardedWithOrder } from "./callerSelfDelegation.ts";

const claimed = { title: "Build", authorizedByMessageId: MessageId.make("forged") };
const ordered = MessageId.make("message:operator");
const records = { recordsSelfDelegationOrder: true };

describe("forwardedWithOrder", () => {
  it("#818/AC-3 sends the order's id this server decided", () => {
    expect(forwardedWithOrder(claimed, ordered, records)).toEqual({
      title: "Build",
      authorizedByMessageId: ordered,
    });
  });

  it.each([
    ["no order", undefined, records],
    ["an environment that cannot record it", ordered, {}],
    ["unread features", ordered, undefined],
  ])("#818/AC-3 sends no id with %s, whatever the agent claimed", (_name, id, features) => {
    expect(forwardedWithOrder(claimed, id, features)).toEqual({ title: "Build" });
  });
});
