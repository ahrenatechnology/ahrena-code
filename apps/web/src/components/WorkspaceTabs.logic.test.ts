import { describe, expect, it } from "vite-plus/test";

import { workspaceTabsWheelScrollDelta, type WheelScrollInput } from "./WorkspaceTabs.logic";

const overflowing: WheelScrollInput = {
  deltaX: 0,
  deltaY: 40,
  ctrlKey: false,
  metaKey: false,
  scrollWidth: 900,
  clientWidth: 300,
};

describe("#339/AC-2 workspaceTabsWheelScrollDelta", () => {
  it("turns a vertical wheel into a sideways scroll when the strip overflows", () => {
    expect(workspaceTabsWheelScrollDelta(overflowing)).toBe(40);
    expect(workspaceTabsWheelScrollDelta({ ...overflowing, deltaY: -25 })).toBe(-25);
  });

  it("leaves the event alone when it should not be taken over", () => {
    expect(workspaceTabsWheelScrollDelta({ ...overflowing, scrollWidth: 300 })).toBeNull();
    expect(workspaceTabsWheelScrollDelta({ ...overflowing, deltaX: 60 })).toBeNull();
    expect(workspaceTabsWheelScrollDelta({ ...overflowing, ctrlKey: true })).toBeNull();
    expect(workspaceTabsWheelScrollDelta({ ...overflowing, metaKey: true })).toBeNull();
  });
});
