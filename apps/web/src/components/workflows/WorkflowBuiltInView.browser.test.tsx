import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, type WorkflowGraph } from "@t3tools/contracts";
import { AsyncResult, AtomRegistry } from "effect/reactivity";
import { useState, type ReactNode } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { WorkflowBuiltInView } from "./WorkflowBuiltInView";

const environmentId = EnvironmentId.make("laptop");
const graph: WorkflowGraph = {
  workflow: "deliver-issue",
  version: 1,
  entries: ["t"],
  nodes: [
    { id: "t", kind: "trigger", label: "started by hand" },
    { id: "p", kind: "agent", name: "plan", label: "plan" },
  ],
  edges: [{ from: "t", to: "p", kind: "sequence" }],
  groups: [],
  gaps: [],
};

/** The app's own atoms, holding what the server would have answered. */
const answered = () =>
  AtomRegistry.make({
    // Seeded atoms have no subscriber until the first render, which would drop them.
    defaultIdleTTL: 60_000,
    initialValues: [
      [
        serverEnvironment.workflowDefinition({ environmentId, input: {} }),
        AsyncResult.success({ builtIn: [{ name: "deliver-issue", version: 1, payload: {} }] }),
      ],
      [
        serverEnvironment.workflowGraph({
          environmentId,
          input: { workflow: "deliver-issue", version: 1 },
        }),
        AsyncResult.success(graph),
      ],
      [serverEnvironment.startWorkflow.permissionAtom(environmentId), true],
    ],
  });

function WithHeader({
  children,
}: {
  readonly children: (actions: HTMLElement | null) => ReactNode;
}) {
  const [actions, setActions] = useState<HTMLElement | null>(null);
  return (
    <>
      <div ref={setActions} />
      {children(actions)}
    </>
  );
}

describe("a built-in workflow", () => {
  it("#658/AC-2 shows its drawn graph in the person's language, and offers to start it", async () => {
    await using _screen = await render(
      <RegistryContext.Provider value={answered()}>
        <WithHeader>
          {(actions) => (
            <WorkflowBuiltInView
              environmentId={environmentId}
              name="deliver-issue"
              away={null}
              actions={actions}
              onStarted={() => {}}
            />
          )}
        </WithHeader>
      </RegistryContext.Provider>,
      { locale: "pt-BR" },
    );
    await expect.element(page.getByText("plan", { exact: true })).toBeVisible();
    await expect.element(page.getByText("iniciado manualmente")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "Iniciar" }));
    await expect.element(page.getByRole("dialog")).toBeVisible();
  });
});
