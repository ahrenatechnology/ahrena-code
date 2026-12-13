import { describe, expect, it } from "vite-plus/test";

import { activePlannerSection, modeForRoute, otherMode } from "./sidebarMode.logic";

describe("sidebarMode.logic (#103)", () => {
  it("AC-9: a Planner route opens Planner", () => {
    expect(modeForRoute({ pathname: "/planner/roadmap", hasThreadTarget: false })).toBe("planner");
    expect(modeForRoute({ pathname: "/planner/unknown", hasThreadTarget: false })).toBe("planner");
    expect(modeForRoute({ pathname: "/planner/roadmap/extra", hasThreadTarget: false })).toBe(
      "planner",
    );
  });

  it("AC-9: a thread or draft route opens Builder", () => {
    expect(modeForRoute({ pathname: "/local/thread-1", hasThreadTarget: true })).toBe("builder");
    expect(modeForRoute({ pathname: "/draft/abc", hasThreadTarget: true })).toBe("builder");
  });

  it("AC-9: a route of neither kind leaves the mode alone", () => {
    expect(modeForRoute({ pathname: "/", hasThreadTarget: false })).toBeNull();
    expect(modeForRoute({ pathname: "/settings/general", hasThreadTarget: false })).toBeNull();
    expect(modeForRoute({ pathname: "/plannerish", hasThreadTarget: false })).toBeNull();
  });

  it("AC-7: the toggle goes to the other mode", () => {
    expect(otherMode("builder")).toBe("planner");
    expect(otherMode("planner")).toBe("builder");
  });

  it("AC-2: the open section follows the route, an unknown id shows Initiatives", () => {
    expect(activePlannerSection("/planner/brain")).toBe("brain");
    expect(activePlannerSection("/planner/unknown")).toBe("initiatives");
    expect(activePlannerSection("/local/thread-1")).toBeNull();
    expect(activePlannerSection("/")).toBeNull();
  });
});
