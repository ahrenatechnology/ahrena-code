import { assert, it } from "@effect/vitest";

import { subagentThreadTitle } from "./subagentProjection.ts";

it("#551/AC-5 never gives a nested fallback child the title of its fallback parent", () => {
  const parentTitle = subagentThreadTitle({ prompt: "", ordinal: 1 });
  const childTitle = subagentThreadTitle({ prompt: "", ordinal: 1, parentTitle });

  assert.strictEqual(parentTitle, "Subagent 1");
  assert.notStrictEqual(childTitle, parentTitle);
  assert.strictEqual(childTitle, "Subagent 1.1");
});

it("#551/AC-5 extends the lineage one level per nested fallback child", () => {
  assert.strictEqual(
    subagentThreadTitle({ prompt: " ", ordinal: 2, parentTitle: "Subagent 1.1" }),
    "Subagent 1.1.2",
  );
});

it("#551/AC-5 keeps the plain ordinal when the parent has a title of its own", () => {
  assert.strictEqual(
    subagentThreadTitle({ prompt: "", ordinal: 2, parentTitle: "Fix login (#12)" }),
    "Subagent 2",
  );
});

it("#551/AC-5 ignores a provider agent path as a title and falls back to the lineage ordinal", () => {
  assert.strictEqual(
    subagentThreadTitle({
      title: "/root/alpha",
      prompt: "",
      ordinal: 1,
      parentTitle: "Subagent 1",
    }),
    "Subagent 1.1",
  );
  assert.strictEqual(subagentThreadTitle({ title: "/root", prompt: "", ordinal: 3 }), "Subagent 3");
});
