import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { WorkflowRunStarter } from "./WorkflowRunStarter";

describe("who started a run", () => {
  it("#670/AC-4 names the starter", () => {
    expect(renderToStaticMarkup(<WorkflowRunStarter startedBy="Laptop" />)).toContain(
      "started by Laptop",
    );
  });

  it("#670/AC-4 says nothing when the run has no starter recorded", () => {
    expect(renderToStaticMarkup(<WorkflowRunStarter startedBy={undefined} />)).toBe("");
  });
});
