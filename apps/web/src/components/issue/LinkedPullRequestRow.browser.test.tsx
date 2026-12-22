import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { render } from "../../../test/render";
import { LinkedPullRequestRow } from "./LinkedPullRequestRow";

const bareLink = {
  repository: "acme/demo",
  number: 12,
  url: "https://github.com/acme/demo/pull/12",
};

const snapshotLink = {
  ...bareLink,
  title: "Publish the release notes",
  state: "open" as const,
  closesIssue: true,
};

describe("LinkedPullRequestRow", () => {
  it("shows the link glyph and the full name without a snapshot", async () => {
    await using screen = await render(
      <LinkedPullRequestRow link={bareLink} scope="acme/demo" onSelect={null} />,
    );
    await expect.element(page.getByText("acme/demo#12", { exact: true })).toBeVisible();
    expect(screen.container.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(1);
    expect(screen.container.querySelector('svg[role="img"]')).toBeNull();
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it("shows the title, the closing note and a short number in the same repository", async () => {
    await using screen = await render(
      <LinkedPullRequestRow link={snapshotLink} scope="Acme/Demo" onSelect={null} />,
    );
    await expect.element(page.getByText("Publish the release notes")).toBeVisible();
    await expect.element(page.getByText("Closes this issue")).toBeVisible();
    await expect.element(page.getByText("#12", { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("img", { name: "Open" })).toBeVisible();
    expect(screen.container.textContent).not.toContain("acme/demo");
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it("prefixes the number with the repository when it is another one", async () => {
    await using _screen = await render(
      <LinkedPullRequestRow link={snapshotLink} scope="acme/other" onSelect={null} />,
    );
    await expect.element(page.getByText("acme/demo#12", { exact: true })).toBeVisible();
  });

  it("is a button that calls onSelect when one is set", async () => {
    const onSelect = vi.fn();
    await using screen = await render(
      <LinkedPullRequestRow link={bareLink} scope="acme/demo" onSelect={onSelect} />,
    );
    expect(screen.container.querySelector("a")).toBeNull();
    await screen.getByRole("button", { name: "acme/demo#12" }).click();
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it("is an external link when onSelect is null", async () => {
    await using screen = await render(
      <LinkedPullRequestRow link={bareLink} scope="acme/demo" onSelect={null} />,
    );
    const anchor = screen.getByRole("link", { name: "acme/demo#12" });
    await expect.element(anchor).toHaveAttribute("href", bareLink.url);
    await expect.element(anchor).toHaveAttribute("target", "_blank");
    await expect.element(anchor).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.container.querySelector("button")).toBeNull();
  });
});
