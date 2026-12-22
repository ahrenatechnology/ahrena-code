import { createMemoryHistory } from "@tanstack/react-router";
import {
  WorkflowRequestError,
  WS_METHODS,
  type WorkflowDefinitionDraftResult,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The route loads the page lazily, and the page the editor; importing both keeps their first
// transform out of the test's timeout.
import "~/components/workflows/WorkflowDefinitionEditor";
import "~/components/workflows/WorkflowsPage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { auditAccessibility } from "../../../test/axe";
import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the app is real above the wire; only its connection is the fake environment.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const SOURCE = "const release = 1;\n";
const DRAFTED = "const weekly = 2;\n";
const REQUEST = "Open a release PR every Friday.";

/** The code editor's content, which lives in the diff component's shadow root. */
const editorContent = () =>
  document
    .querySelector("diffs-container")
    ?.shadowRoot?.querySelector<HTMLElement>("[data-content]");
const bufferText = () =>
  [...(editorContent()?.querySelectorAll("[data-line]") ?? [])]
    .map((line) => line.textContent)
    .join("\n");
const editorIsEditable = () => editorContent()?.getAttribute("contenteditable") === "true";
// The editor turns editable once its highlight workers answer, which on a busy machine outlasts
// the default wait.
const untilHighlighted = { timeout: 8_000 };

/** The app on `release.ts` in the definitions editor, over a server that holds its draft reply. */
async function openEditor() {
  await using stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([], { settings: { workflowsEnabled: true } }));
  const drafts: Array<unknown> = [];
  /** Every call that would change a file on the server. */
  const writes: Array<unknown> = [];
  const reply = Deferred.makeUnsafe<WorkflowDefinitionDraftResult, WorkflowRequestError>();
  stack.use(
    answerRpc(WS_METHODS.workflowsGetDefinition, () =>
      Effect.succeed({
        directory: "/workflows",
        single: false,
        files: [{ name: "release.ts", source: SOURCE, problems: [], workflows: [] }],
        problems: [],
        revision: 1,
      }),
    ),
  );
  stack.use(
    answerRpc(WS_METHODS.workflowsDraftDefinition, (input: unknown) => {
      drafts.push(input);
      return Deferred.await(reply);
    }),
  );
  for (const method of [WS_METHODS.workflowsSaveDefinition, WS_METHODS.workflowsDeleteDefinition]) {
    stack.use(
      answerRpc(method, (input: unknown) => {
        writes.push(input);
        return Effect.succeed({ changed: true, problems: [] });
      }),
    );
  }
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const width = window.innerWidth;
  const height = window.innerHeight;
  await page.viewport(1440, 960);
  stack.defer(() => page.viewport(width, height));
  const router = getRouter(
    createMemoryHistory({
      initialEntries: [`/workflows?env=${ENVIRONMENT_ID}&definitions=true&file=release.ts`],
    }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await vi.waitFor(() => expect(editorIsEditable()).toBe(true), untilHighlighted);
  const resources = stack.move();
  return {
    drafts,
    writes,
    answer: (result: WorkflowDefinitionDraftResult) =>
      Deferred.doneUnsafe(reply, Effect.succeed(result)),
    fail: (message: string) =>
      Deferred.doneUnsafe(reply, Effect.fail(new WorkflowRequestError({ message }))),
    [Symbol.asyncDispose]: () => resources.disposeAsync(),
  };
}

const panelTitle = () => page.getByText("Ask for changes", { exact: true });
const requestBox = () => page.getByRole("textbox", { name: "Request", exact: true });
const send = () => page.getByRole("button", { name: "Send", exact: true });
const save = () => page.getByRole("button", { name: "Save", exact: true });

describe("WorkflowDefinitionEditor chat panel", () => {
  it("drafts a request into the buffer as an unsaved edit, saving nothing", async () => {
    await using editor = await openEditor();

    await expect.element(panelTitle()).toBeVisible();
    await expect.element(requestBox()).toBeVisible();
    // The panel is beside the editor, on its right.
    expect(requestBox().element().getBoundingClientRect().left).toBeGreaterThanOrEqual(
      document.querySelector("diffs-container")!.getBoundingClientRect().right,
    );
    await requestBox().fill(REQUEST);
    await send().click();

    await expect.element(page.getByText("Writing the draft…")).toBeVisible();
    await expect.element(send()).toBeDisabled();
    expect(editorIsEditable()).toBe(false);
    await vi.waitFor(() =>
      expect(editor.drafts).toEqual([{ name: "release.ts", source: SOURCE, request: REQUEST }]),
    );

    editor.answer({
      source: DRAFTED,
      problems: [{ line: 1, message: 'Expected ";".' }],
    });

    await vi.waitFor(() => expect(bufferText()).toContain("const weekly = 2;"), untilHighlighted);
    expect(bufferText()).not.toContain("const release = 1;");
    await expect.element(page.getByText("Unsaved changes")).toBeVisible();
    await expect.element(save()).toBeEnabled();
    const problems = page.getByRole("alert").filter({ hasText: "The draft has problems." });
    await expect.element(problems).toMatchTextContent("Nothing was saved.");
    await expect.element(problems).toMatchTextContent('Expected ";".');
    expect(editor.writes).toEqual([]);
    // The assembled page. Left for a follow-up, both older than the panel: the muted text of the
    // header's unpressed Code/Graph toggle, and of the problem list's lines on its error tint.
    expect(
      await auditAccessibility(document.body, [
        { rule: "color-contrast", selector: '[data-slot="toggle"][data-variant="segmented"]' },
        { rule: "color-contrast", selector: '[role="alert"] li' },
      ]),
    ).toEqual([]);

    await page.getByRole("button", { name: "Restore the previous text" }).click();
    await vi.waitFor(() => expect(bufferText()).toContain("const release = 1;"), untilHighlighted);
    expect(bufferText()).not.toContain("const weekly = 2;");
    await expect.element(problems).not.toBeInTheDocument();
    await expect.element(save()).toBeDisabled();
    expect(editor.writes).toEqual([]);
  });

  it("shows a failed draft in the panel and leaves the buffer as it was", async () => {
    await using editor = await openEditor();
    await expect.element(panelTitle()).toBeVisible();
    using warned = vi.spyOn(console, "warn");
    using errored = vi.spyOn(console, "error");

    // An unsaved edit of the person's own, which the failure must not take.
    await userEvent.click(editorContent()!);
    await userEvent.keyboard("{Control>}{Home}{/Control}x");
    await vi.waitFor(() => expect(bufferText()).toContain("xconst release"));
    const before = bufferText();

    await requestBox().fill(REQUEST);
    await send().click();
    await expect.element(send()).toBeDisabled();

    editor.fail("Could not draft the workflow.");

    const alert = page.getByRole("alert").filter({ hasText: "Could not write the draft" });
    await expect.element(alert).toMatchTextContent("Could not draft the workflow.");
    await expect.element(send()).toBeEnabled();
    await expect.element(requestBox()).toHaveValue(REQUEST);
    await vi.waitFor(() => expect(editorIsEditable()).toBe(true), untilHighlighted);
    expect(bufferText()).toBe(before);
    expect(editor.writes).toEqual([]);
    // The failure carries whatever the server or the transport put in it: the panel alone shows it.
    const logged = [...warned.mock.calls, ...errored.mock.calls].map(String).join("\n");
    expect(logged).not.toContain("workflow definition draft");
  });
});
