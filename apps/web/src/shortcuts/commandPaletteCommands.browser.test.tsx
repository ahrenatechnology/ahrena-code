import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { useCommandPaletteMount, useCommandPaletteStore } from "../commandPaletteStore";
import { useThemeEditorStore } from "../components/settings/themeEditorStore";
import { installCommandPaletteCommands } from "./commandPaletteCommands";

const workflowEnvironments = vi.hoisted(() => ({
  ids: [] as ReadonlyArray<string>,
  waiting: [] as ReadonlyArray<{ environmentId: string; questions: number }>,
}));
vi.mock("../components/workflows/useWorkflowEnvironmentIds", async () => {
  const { workflowsQueueSearch } = await import("../components/workflows/workflowInbox.logic");
  return {
    readWorkflowEnvironmentIds: () => workflowEnvironments.ids,
    readWorkflowsQueueSearch: (location: { pathname: string; search: unknown }) =>
      workflowsQueueSearch({
        waiting: workflowEnvironments.waiting.map((entry) => ({
          environmentId: EnvironmentId.make(entry.environmentId),
          questions: entry.questions,
        })),
        primaryEnvironmentId: null,
        location,
      }),
    useWorkflowEnvironmentIds: () => workflowEnvironments.ids,
    useWorkflowsStarting: () => false,
  };
});

const keybindings = compileResolvedKeybindingsConfig([
  { key: "mod+k", command: "commandPalette.toggle" },
  { key: "mod+alt+shift+t", command: "themeEditor.toggle" },
  { key: "mod+u", command: "usage.open" },
  { key: "mod+shift+w", command: "workflows.open" },
]);

function MountedPalette() {
  useCommandPaletteMount();
  return null;
}

function setup(
  workflowEnvironmentIds: ReadonlyArray<string> = [],
  waiting: ReadonlyArray<{ environmentId: string; questions: number }> = [],
) {
  workflowEnvironments.ids = workflowEnvironmentIds.map((id) => EnvironmentId.make(id));
  workflowEnvironments.waiting = waiting;
  useCommandPaletteStore.setState(useCommandPaletteStore.getInitialState(), true);
  useThemeEditorStore.setState(useThemeEditorStore.getInitialState(), true);
}

describe("command palette shortcuts", () => {
  it("open the palette while it is mounted, keep it open on repeat, and it closes when it unmounts", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<MountedPalette />, { router: "/" });
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );

    await userEvent.keyboard("{Control>}k{/Control}");
    expect(useCommandPaletteStore.getState().open).toBe(true);

    const repeatEvent = new KeyboardEvent("keydown", {
      key: "k",
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(repeatEvent);
    expect(repeatEvent.defaultPrevented).toBe(true);
    expect(useCommandPaletteStore.getState().open).toBe(true);

    await screen.rerender(<div />);
    expect(useCommandPaletteStore.getState().open).toBe(false);
  });

  it("opens Workflows on Needs you in an environment with questions waiting, from anywhere", async () => {
    setup(
      ["environment-a", "environment-b"],
      [
        { environmentId: "environment-a", questions: 0 },
        { environmentId: "environment-b", questions: 2 },
      ],
    );
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<MountedPalette />, { router: "/usage" });
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );

    await userEvent.keyboard("{Control>}{Shift>}w{/Shift}{/Control}");

    await vi.waitFor(() =>
      expect(screen.router!.state.location.search).toEqual({ view: "queue", env: "environment-b" }),
    );
    expect(screen.router!.state.location.pathname).toBe("/workflows");
  });

  it("returns to Needs you from the Workflows page, keeping its environment, only while an environment has workflows on", async () => {
    setup(["environment-a"]);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<MountedPalette />, {
      router: "/workflows?env=environment-a&run=run-1&definitions=true",
    });
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );
    useCommandPaletteStore.setState({ open: true });

    await userEvent.keyboard("{Control>}{Shift>}w{/Shift}{/Control}");

    await vi.waitFor(() =>
      expect(screen.router!.state.location.search).toEqual({ view: "queue", env: "environment-a" }),
    );
    expect(screen.router!.state.location.pathname).toBe("/workflows");
    expect(useCommandPaletteStore.getState().open).toBe(false);
  });

  it("leaves the key alone when no environment has workflows on", async () => {
    setup();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(<MountedPalette />, { router: "/" });
    using commands = new DisposableStack();
    commands.defer(
      installCommandPaletteCommands(screen.router!, { keybindings: () => keybindings }),
    );

    const press = new KeyboardEvent("keydown", {
      key: "w",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(press);

    expect(press.defaultPrevented).toBe(false);
    expect(screen.router!.state.location.pathname).toBe("/");
  });
});
