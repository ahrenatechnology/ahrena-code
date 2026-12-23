import { ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { render } from "../../../test/render";
import {
  IssueDevelopment,
  type IssueDevelopmentProps,
  type IssueDevelopmentThread,
} from "./IssueDevelopment";

const pullRequest = (number: number, title: string | null) => ({
  host: "github.com",
  repository: "acme/demo",
  number,
  url: `https://github.com/acme/demo/pull/${number}`,
  snapshot: title === null ? null : { state: "open" as const, title },
});

const thread = (overrides: Partial<IssueDevelopmentThread> = {}): IssueDevelopmentThread => ({
  id: ThreadId.make("thread-1"),
  projectId: ProjectId.make("project-1"),
  title: "Publish the release notes",
  archivedAt: null,
  settled: false,
  state: "running",
  pullRequests: [],
  ...overrides,
});

const ready = (...threads: ReadonlyArray<IssueDevelopmentThread>) => ({
  status: "ready" as const,
  threads,
});

const threePullRequests = [
  pullRequest(1, "First change"),
  pullRequest(2, null),
  pullRequest(3, "Third change"),
];

function block(overrides: Partial<IssueDevelopmentProps> = {}) {
  return (
    <IssueDevelopment
      surface="preview"
      repository="acme/demo"
      startAction="available"
      threads={ready()}
      onStart={() => {}}
      onOpenThread={() => {}}
      onShowAllThreads={() => {}}
      onRetry={() => {}}
      {...overrides}
    />
  );
}

const states: ReadonlyArray<{
  name: string;
  props: Partial<IssueDevelopmentProps>;
  shows: ReadonlyArray<string>;
  buttons: ReadonlyArray<string>;
}> = [
  { name: "F1 preview, no thread", props: {}, shows: [], buttons: ["Start development"] },
  {
    name: "F1 panel, no thread",
    props: { surface: "panel" },
    shows: ["Development", "No threads yet."],
    buttons: ["Development", "Start development"],
  },
  {
    name: "F2 and B4, running",
    props: { threads: ready(thread()) },
    shows: ["Working", "Publish the release notes"],
    buttons: ["Open thread"],
  },
  {
    name: "F3 and B4, waiting",
    props: { threads: ready(thread({ state: "waiting" })) },
    shows: ["Awaiting Input"],
    buttons: ["Open thread"],
  },
  {
    name: "F4, completed",
    props: { threads: ready(thread({ state: "completed" })) },
    shows: ["Completed"],
    buttons: ["Open thread", "Start development"],
  },
  {
    name: "F5, failed",
    props: { threads: ready(thread({ state: "failed" })) },
    shows: ["Failed"],
    buttons: ["Open thread", "Start development"],
  },
  {
    name: "F6, more than one thread",
    props: {
      threads: ready(thread(), thread({ id: ThreadId.make("thread-2"), state: "completed" })),
    },
    shows: ["Working"],
    buttons: ["Open thread", "See all threads (2)"],
  },
  { name: "F7, loading", props: { threads: { status: "loading" } }, shows: [], buttons: [] },
  {
    name: "F8, failed to load",
    props: { threads: { status: "failed" } },
    shows: ["Could not load the threads of this issue."],
    buttons: ["Try again", "Start development"],
  },
  {
    name: "F9, older server",
    props: {
      startAction: "hidden",
      threads: ready(thread({ state: undefined, pullRequests: undefined })),
    },
    shows: ["Publish the release notes"],
    buttons: ["Open thread"],
  },
  {
    name: "F10, B3, B5 and B6, no start action",
    props: { startAction: "hidden", threads: ready(thread({ state: "completed" })) },
    shows: ["Completed"],
    buttons: ["Open thread"],
  },
];

describe("IssueDevelopment", () => {
  it.each(states)("#253/AC-4 AC-5 AC-7 AC-8 draws $name", async ({ props, shows, buttons }) => {
    await using screen = await render(block(props));
    for (const text of shows) {
      await expect.element(screen.getByText(text, { exact: true }).first()).toBeVisible();
    }
    await expect
      .poll(() =>
        [...screen.container.querySelectorAll("button")].map((button) => button.textContent),
      )
      .toEqual(buttons);
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it.each(["preview", "panel"] as const)(
    "#253/AC-5 draws nothing on the %s without a thread or a start action",
    async (surface) => {
      await using screen = await render(block({ surface, startAction: "hidden" }));
      expect(screen.container.textContent).toBe("");
    },
  );

  it("#253/AC-9 keeps a forbidden start focusable, says why and starts nothing", async () => {
    const onStart = vi.fn();
    await using screen = await render(block({ startAction: "forbidden", onStart }));
    const start = screen.getByRole("button", { name: "Start development" });
    await expect.element(start).toHaveAttribute("aria-disabled", "true");
    await userEvent.tab();
    await expect.element(start).toHaveFocus();
    await expect
      .element(page.getByText("You do not have permission to start threads on this environment."))
      .toBeVisible();
    await userEvent.keyboard("{Enter}");
    await start.click({ force: true });
    expect(onStart).not.toHaveBeenCalled();
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it("#253/AC-4 opens the active thread in one click", async () => {
    const onOpenThread = vi.fn();
    await using screen = await render(block({ threads: ready(thread()), onOpenThread }));
    await screen.getByRole("button", { name: "Open thread" }).click();
    expect(onOpenThread).toHaveBeenCalledWith("thread-1");
  });

  it.each([
    { surface: "preview" as const, rows: 2, more: ["1 more pull request"] },
    { surface: "panel" as const, rows: 3, more: [] },
  ])("#253/AC-8 lists $rows pull requests on the $surface", async ({ surface, rows, more }) => {
    await using screen = await render(
      block({ surface, threads: ready(thread({ pullRequests: threePullRequests })) }),
    );
    await expect.poll(() => screen.container.querySelectorAll("a[href]").length).toBe(rows);
    await expect.element(screen.getByRole("link", { name: "acme/demo#2" })).toBeVisible();
    for (const name of more) {
      await expect.element(screen.getByRole("button", { name })).toBeVisible();
    }
  });
});
