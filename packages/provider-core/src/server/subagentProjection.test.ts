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

it("#551/AC-5 discards a provider title that repeats the parent's title (whitespace aside) and uses the prompt", () => {
  assert.strictEqual(
    subagentThreadTitle({
      title: "  Fix login  ",
      prompt: "Investigate the session cookie",
      ordinal: 1,
      parentTitle: "Fix login",
    }),
    "Investigate the session cookie",
  );
});

it("#551/AC-5 falls to the lineage fallback when the provider title and the prompt both repeat the parent's title", () => {
  assert.strictEqual(
    subagentThreadTitle({
      title: "Fix login",
      prompt: " Fix login ",
      ordinal: 2,
      parentTitle: "Fix login",
    }),
    "Subagent 2",
  );
});

it("#551/AC-5 falls to the fallback when only the prompt repeats the parent's title", () => {
  assert.strictEqual(
    subagentThreadTitle({ prompt: "Fix login", ordinal: 3, parentTitle: " Fix login " }),
    "Subagent 3",
  );
  assert.strictEqual(
    subagentThreadTitle({ prompt: "Subagent 1", ordinal: 2, parentTitle: "Subagent 1" }),
    "Subagent 1.2",
  );
});

it("#551/AC-5 falls to the fallback when the shortened prompt repeats the parent's title", () => {
  const prompt = "Investigate the flaky checkout test and report which step races with the timer";
  assert.strictEqual(prompt.length, 78);
  const parentTitle = `${prompt.slice(0, 69)}...`;
  assert.strictEqual(subagentThreadTitle({ prompt, ordinal: 4, parentTitle }), "Subagent 4");
});

it("#551/AC-5 uses the prompt when the shortened provider title repeats the parent's title", () => {
  const title = "Investigate the flaky checkout test and report which step races with the timer";
  const parentTitle = `${title.slice(0, 69)}...`;
  assert.strictEqual(
    subagentThreadTitle({ title, prompt: "Check the timer", ordinal: 4, parentTitle }),
    "Check the timer",
  );
});

it("#551/AC-5 falls to the fallback when the provider title and prompt repeat a parent title longer than 72 characters", () => {
  const parentTitle =
    "Investigate the flaky checkout test and report which step races with the timer in CI";
  assert.isAbove(parentTitle.length, 72);
  assert.strictEqual(
    subagentThreadTitle({ title: parentTitle, prompt: parentTitle, ordinal: 2, parentTitle }),
    "Subagent 2",
  );
});
