/// <reference lib="dom" />
import { writeFakeCli } from "@t3tools/provider-testing/fakeCli";
import { IssueTrackerKind } from "@t3tools/contracts";
import { expect } from "e2e";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";

import { T3_HOME } from "../e2e.config.ts";
import { run } from "./shell.ts";
import { rpcClient, runPromise, test, WEB } from "./t3.ts";

const HOST = "gitlab.scenario.invalid";
const SCOPE = "example/demo";
const ISSUE_URL = `https://${HOST}/${SCOPE}/-/issues/42`;
const ISSUE_TITLE = "Publish the release notes";

// Only the forge CLI is fake: the server reads the issue, starts the thread and links it for real.
const fakeGlab = `
  const path = process.argv[3] ?? "";
  if (path === "user") {
    console.log(JSON.stringify({ username: "scenario-user" }));
  } else if (path.startsWith("projects/example%2Fdemo/issues?")) {
    console.log(JSON.stringify([{
      iid: 42,
      title: ${JSON.stringify(ISSUE_TITLE)},
      web_url: ${JSON.stringify(ISSUE_URL)},
      description: "Check the release notes.",
      state: "opened",
      created_at: "2026-10-01T00:00:00.000Z",
      updated_at: "2026-10-01T00:00:00.000Z",
    }]));
  } else {
    console.log("[]");
  }
`;

test(
  "Starting development from an issue preview opens the thread and the preview then shows it",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const workspace = await t3.project("demo");
    await runPromise(
      run("git", ["remote", "add", "origin", `git@${HOST}:${SCOPE}.git`], { cwd: workspace }),
    );
    const linkedSessions = () =>
      runPromise(
        Effect.flatMap(rpcClient(T3_HOME, app.baseUrl ?? ""), (client) =>
          client["issues.linkedThreads"]({
            tracker: IssueTrackerKind.make("gitlab"),
            host: HOST,
            scope: SCOPE,
            key: "42",
          }),
        ).pipe(Effect.scoped),
      ).then((result) => result.threads);
    // The CLI wrote the seeded message, so the transcript shows it collapsed.
    const hoverIssueLink = async () => {
      // A cold dev server can take minutes to serve the first thread on a busy machine.
      await screen.getByRole("button", /^Agent Please/).waitFor({ timeout: 180_000 });
      await screen.getByRole("button", /^Agent Please/).tap();
      await browser.locator(`a[href="${ISSUE_URL}"]`).last().hover();
    };
    try {
      writeFakeCli({ directory: `${T3_HOME}/bin`, name: "glab", source: fakeGlab });
      const reading = await t3.thread({
        project: workspace,
        title: "Release planning",
        messages: [`Please look at ${ISSUE_URL}`],
      });
      await t3.open(reading);
      await hoverIssueLink();
      // The card with the issue title proves the seed works; what follows is the feature.
      await screen.getByText(ISSUE_TITLE, { exact: true }).waitFor();
      await app.screenshot("issue-preview");

      await screen.getByRole("button", "Start development", { exact: true }).tap();
      await screen.getByRole("button", "Start", { exact: true }).tap();

      await expect.poll(async () => (await linkedSessions()).length).toBe(1);
      const [session] = await linkedSessions();
      await expect
        .poll(() => browser.evaluate(() => decodeURIComponent(location.pathname)))
        .toContain(`/${session?.id}`);

      await screen.getByRole("button", "Release planning, demo", { exact: true }).tap();
      await hoverIssueLink();
      await screen.getByText(ISSUE_TITLE, { exact: true }).waitFor();
      await app.screenshot("issue-preview-after-start");
      await expect(screen.getByRole("button", "Open thread", { exact: true })).toBeVisible();
    } finally {
      // Every scenario shares this server and its PATH, so this glab must not outlive this one.
      await runPromise(
        Effect.flatMap(FileSystem.FileSystem, (fs) =>
          Effect.forEach(
            ["glab", "glab-stub.mjs", "glab-env.json"],
            (name) => fs.remove(`${T3_HOME}/bin/${name}`, { force: true }),
            { discard: true },
          ),
        ),
      );
    }
  },
);
