import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { WorkflowStartForm } from "./WorkflowStartForm";

const url = "https://github.com/acme/shop/issues/11";

describe("start a built-in workflow", () => {
  it("#658/AC-3 sends deliver-issue for the only project once the request is written", async () => {
    const sent: Array<unknown> = [];
    await using _screen = await render(
      <WorkflowStartForm
        form="deliver-issue"
        projects={[{ id: "p1", title: "shop" }]}
        canStart
        onClose={() => {}}
        onStart={(payload) => {
          sent.push(payload);
          return Promise.resolve("Workflows are turned off.");
        }}
      />,
    );
    const start = page.getByRole("button", { name: "Start", exact: true });
    await expect.element(start).toBeDisabled();
    await userEvent.type(page.getByRole("textbox", { name: "Issue URL or request" }), url);
    await userEvent.click(start);
    await vi.waitFor(() => expect(sent).toEqual([{ project: "p1", request: url }]));
    await expect.element(page.getByRole("alert")).toHaveTextContent("Workflows are turned off.");
  });
});
