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
    await userEvent.click(page.getByRole("button", { name: /Develop issue/ }));
    expect(opened).toEqual(["develop-issue"]);
  });

  it("#704/AC-1 names each one in the reader's language, else by the server's label, else by id", async () => {
    await using _screen = await render(
      <WorkflowBuiltInList
        builtIns={[
          { name: "develop-issue", label: "Develop issue", version: 1, payload: {} },
          { name: "ship-release", label: "Ship a release", version: 1, payload: {} },
          { name: "triage-inbox", version: 1, payload: {} },
        ]}
        onOpen={() => undefined}
      />,
      { locale: "pt-BR" },
    );
    await expect.element(page.getByText("Desenvolver issue", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Ship a release", { exact: true })).toBeVisible();
    await expect.element(page.getByText("triage-inbox", { exact: true })).toBeVisible();
  });
});
