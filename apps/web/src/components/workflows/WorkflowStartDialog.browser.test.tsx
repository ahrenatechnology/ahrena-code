import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, WorkflowRequestError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { environmentProjects } from "../../state/projects";
import { serverEnvironment } from "../../state/server";
import { WorkflowStartDialog } from "./WorkflowStartDialog";

const environmentId = EnvironmentId.make("laptop");
const url = "https://github.com/acme/shop/issues/11";

describe("starting a built-in workflow", () => {
  it("#658/AC-3 sends the start, keeps its key on a retry and hands back the run", async () => {
    const registry = AtomRegistry.make({
      // Seeded atoms have no subscriber until the first render, which would drop them.
      defaultIdleTTL: 60_000,
      initialValues: [
        [
          environmentProjects.projectsAtom,
          [{ environmentId, id: "p1", title: "shop", isScratch: false }],
        ],
        [serverEnvironment.startWorkflow.permissionAtom(environmentId), true],
      ],
    });
    // The one double: the request that would leave for the server.
    using send = vi
      .spyOn(serverEnvironment.startWorkflow, "run")
      .mockReturnValueOnce(
        Effect.fail(new WorkflowRequestError({ message: "Workflows are turned off." })),
      )
      .mockReturnValueOnce(Effect.succeed({ runId: "run-1" }));
    const onStarted = vi.fn();
    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <WorkflowStartDialog
          environmentId={environmentId}
          form="deliver-issue"
          onClose={() => {}}
          onStarted={onStarted}
        />
      </RegistryContext.Provider>,
    );
    await userEvent.type(page.getByRole("textbox", { name: "Issue URL or request" }), url);
    const start = page.getByRole("button", { name: "Start", exact: true });
    await userEvent.click(start);
    await expect.element(page.getByRole("alert")).toHaveTextContent("Workflows are turned off.");
    await userEvent.click(start);
    await vi.waitFor(() => expect(onStarted).toHaveBeenCalledWith("run-1"));

    const [first, second] = send.mock.calls.map(([, value]) => value);
    expect(first).toEqual({
      environmentId,
      input: {
        workflow: "deliver-issue",
        payload: { project: "p1", request: url },
        idempotencyKey: expect.any(String),
      },
    });
    expect(second).toEqual(first);
  });
});
