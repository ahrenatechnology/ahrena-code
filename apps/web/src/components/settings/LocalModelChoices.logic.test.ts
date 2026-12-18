import { describe, expect, it } from "vite-plus/test";

import { localModelItemView } from "./LocalModelChoices.logic";

describe("localModelItemView", () => {
  it.each([
    {
      when: "the catalog is still loading",
      installed: false,
      state: { kind: "loading" },
      view: { hint: "loading", disabled: true, icon: null },
    },
    {
      when: "the host cannot run local models",
      installed: true,
      state: { kind: "unsupported" },
      view: { hint: "unsupported", disabled: true, icon: null },
    },
    {
      when: "another download runs",
      installed: true,
      state: { kind: "ready", downloading: true },
      view: { hint: "waiting", disabled: true, icon: "check" },
    },
    {
      when: "the model is not on disk and nothing runs",
      installed: false,
      state: { kind: "ready", downloading: false },
      view: { hint: "downloadable", disabled: false, icon: "download" },
    },
  ] as const)("reads the item as $view.hint when $when", ({ installed, state, view }) => {
    expect(localModelItemView({ installed }, state)).toEqual(view);
  });
});
