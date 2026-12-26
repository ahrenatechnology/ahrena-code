import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { WorkflowBuiltInList } from "./WorkflowBuiltInList";

const names = ["build-frontend", "build-backend", "build-data", "develop-issue", "review-change"];

describe("built-in workflows list", () => {
  it("#658/AC-1 lists each one with the badge and opens it, with nothing to edit or delete", async () => {
    const opened: Array<string> = [];
    await using _screen = await render(
      <WorkflowBuiltInList
        builtIns={names.map((name) => ({ name, version: 1, payload: {} }))}
        onOpen={(name) => opened.push(name)}
      />,
    );
    await expect.element(page.getByText("Built-in").first()).toBeVisible();
    expect(page.getByText("Built-in").elements()).toHaveLength(names.length);
    // The only controls are the rows themselves.
    expect(page.getByRole("button").elements()).toHaveLength(names.length);
    await expect
      .element(page.getByText("Takes an issue or a request through plan, build, review and merge."))
      .toBeVisible();
    await userEvent.click(page.getByRole("button", { name: /develop-issue/ }));
    expect(opened).toEqual(["develop-issue"]);
  });
});
