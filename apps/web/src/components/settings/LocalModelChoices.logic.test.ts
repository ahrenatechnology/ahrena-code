import { describe, expect, it } from "vite-plus/test";

import { formatSize, localModelItemView } from "./LocalModelChoices.logic";

describe("LocalModelChoices logic", () => {
  it("shows the catalog's byte counts in the app's MiB figures", () => {
    expect(formatSize(886_000_000)).toBe("845 MB");
    expect(formatSize(751_000_000)).toBe("716 MB");
  });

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
      when: "another download runs and the model is not on disk",
      installed: false,
      state: { kind: "ready", downloading: true },
      view: { hint: "waiting", disabled: true, icon: "download" },
    },
    {
      when: "another download runs and the model is on disk",
      installed: true,
      state: { kind: "ready", downloading: true },
      view: { hint: "waiting", disabled: true, icon: "check" },
    },
    {
      when: "the model is on disk",
      installed: true,
      state: { kind: "ready", downloading: false },
      view: { hint: "installed", disabled: false, icon: "check" },
    },
    {
      when: "the model is not on disk",
      installed: false,
      state: { kind: "ready", downloading: false },
      view: { hint: "downloadable", disabled: false, icon: "download" },
    },
  ] as const)("reads the item as $view.hint when $when", ({ installed, state, view }) => {
    expect(localModelItemView({ installed }, state)).toEqual(view);
  });
});
