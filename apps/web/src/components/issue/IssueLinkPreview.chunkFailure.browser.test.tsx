import { EnvironmentId, IssueTrackerKind, ProjectId, type IssueDetail } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { IssueLinkPreviewFallback } from "./IssueLinkPreview";

type CardFields = "displayKey" | "scope" | "title" | "url" | "state" | "author" | "createdAt";

const detail = vi.hoisted((): Pick<IssueDetail, CardFields> => ({
  displayKey: "#12",
  scope: "acme/demo",
  title: "Keep the preview when its block is missing",
  url: "https://github.com/acme/demo/issues/12",
  state: { category: "open", name: "Open" },
  author: null,
  createdAt: "2026-12-01T00:00:00Z",
}));

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the issue detail comes from a live server connection.
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: detail, error: null })) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- a module that fails to load is the subject.
vi.mock(import("./IssueDevelopmentContainer"), () => {
  throw new TypeError("Failed to fetch dynamically imported module");
});

describe("issue preview whose development block fails to load", () => {
  it("keeps the card body and leaves the block out", async () => {
    // React reports a render error a boundary caught here; it marks the failure as handled.
    const reported = vi.spyOn(console, "error").mockImplementation(() => {});

    await render(
      <IssueLinkPreviewFallback
        originalUrl={detail.url}
        target={{
          environmentId: EnvironmentId.make("env"),
          input: {
            projectId: ProjectId.make("project-1"),
            tracker: IssueTrackerKind.make("github"),
            scope: "acme/demo",
            key: "12",
          },
        }}
      />,
    );

    await vi.waitFor(() => expect(reported).toHaveBeenCalled());
    await expect
      .element(page.getByText("Keep the preview when its block is missing"))
      .toBeVisible();
    reported.mockRestore();
  });
});
