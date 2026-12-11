import { CALM_HOST_PRESSURE, EnvironmentId, type HostPressure, ThreadId } from "@t3tools/contracts";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { act, render } from "../../../test/render";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";

type Machine = { readonly environment: { readonly label: string }; hostPressure: HostPressure };
const state = vi.hoisted(() => ({
  configs: new Map<string, Machine>(),
  permitted: true,
  launches: [] as Array<unknown>,
  forceStops: [] as Array<unknown>,
  disconnected: new Set<string>(),
  presentationsAtom: Symbol("presentationsAtom"),
  hostPressureAtom: Symbol("hostPressureAtom"),
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { presentationsAtom: state.presentationsAtom },
  environmentHostPressureAtom: state.hostPressureAtom,
}));
vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: (atom: unknown, ...rest: ReadonlyArray<unknown>) => {
      if (atom === state.presentationsAtom) {
        return new Map(
          [...state.configs.keys()].map((id) => [
            id,
            { connection: { phase: state.disconnected.has(id) ? "offline" : "connected" } },
          ]),
        );
      }
      if (atom === state.hostPressureAtom) {
        return new Map([...state.configs].map(([id, config]) => [id, config.hostPressure]));
      }
      return (actual.useAtomValue as (...args: ReadonlyArray<unknown>) => unknown)(atom, ...rest);
    },
  };
});
vi.mock("../../state/entities", () => ({
  useServerConfigs: () => state.configs,
  useThreadShell: () => null,
}));
vi.mock("../../hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchWorkspaceRootFor: () => "/demo/scratch",
    openScratchProject: async (environmentId: string) => ({ environmentId, id: "demo-scratch" }),
  }),
}));
vi.mock("../../hooks/useHandleNewThread", () => ({
  useNewThreadHandler:
    () =>
    async (...args: unknown[]) => {
      state.launches.push(args);
      return null;
    },
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => state.permitted,
}));
vi.mock("../chat/useForceStopThread", () => ({
  useForceStopThread: () => ({
    canForceStop: true,
    stoppingThreadId: null,
    forceStopThread: async (...args: unknown[]) => {
      state.forceStops.push(args);
    },
  }),
}));

function setup(machines: Record<string, Partial<HostPressure>>, disconnected: string[] = []) {
  state.permitted = true;
  state.launches = [];
  state.forceStops = [];
  state.disconnected = new Set(disconnected);
  state.configs = new Map(
    Object.entries(machines).map(([label, pressure]) => [
      EnvironmentId.make(label),
      {
        environment: { label },
        hostPressure: {
          ...CALM_HOST_PRESSURE,
          heaviestAgents: [
            {
              threadId: ThreadId.make(`${label}-thread`),
              agent: "codex",
              memoryBytes: 6_000_000_000,
              cpuCores: 2,
            },
          ],
          ...pressure,
        },
      },
    ]),
  );
}

describe("SidebarHostPressureWarning", () => {
  it("names the machine when only one of several is strained", async () => {
    setup({ cups: { memory: "severe" }, nucbox: {} });
    await using screen = await render(<SidebarHostPressureWarning />);
    expect(screen.container.querySelectorAll("[data-host-pressure]")).toHaveLength(1);
    expect(screen.container.textContent).toBe("cups: Low on memory");
  });

  it("stays hidden until the problem clears, then shows its return", async () => {
    using _dismissals = { [Symbol.dispose]: () => localStorage.clear() };
    setup({ cups: { cpu: "severe", severeSince: { cpu: 1_000 } } });
    await using screen = await render(<SidebarHostPressureWarning />);
    await act(() =>
      screen.container.querySelector<HTMLButtonElement>("[data-host-pressure]")!.click(),
    );
    const untilClear = await vi.waitFor(() => {
      const button = [...document.querySelectorAll("button")].find(
        (candidate) => candidate.textContent === "Until it clears",
      );
      expect(button).toBeDefined();
      return button!;
    });
    await act(() => untilClear.click());
    expect(screen.container.textContent).toBe("");

    setup({ cups: { cpu: "severe", severeSince: { cpu: 90_000 } } });
    // The mocked configs are not reactive, so remount to read the new episode.
    await screen.rerender(<SidebarHostPressureWarning key="returned" />);
    expect(screen.container.textContent).toBe("cups: CPU pressure");
  });
});

it("keeps diagnostic drafts on the selected environment and respects permission", async () => {
  setup({ local: { cpu: "severe" }, remote: { io: "severe" } });
  state.permitted = false;
  await using screen = await render(<SidebarHostPressureWarning />);
  await act(() =>
    screen.container.querySelector<HTMLButtonElement>("[data-host-pressure]")!.click(),
  );
  await expect.element(page.getByText("Dismiss notice", { exact: true })).toBeVisible();
  expect(document.querySelectorAll("button")).not.toContainEqual(
    expect.objectContaining({ textContent: "Open diagnostic chat" }),
  );
  expect(state.launches).toEqual([]);
  state.permitted = true;
  await screen.rerender(<SidebarHostPressureWarning key="permitted" />);
  await act(() =>
    screen.container.querySelector<HTMLButtonElement>("[data-host-pressure]")!.click(),
  );
  await page.getByRole("button", { name: "Open diagnostic chat" }).nth(1).click();
  expect(state.launches).toEqual([
    [
      { environmentId: "remote", projectId: "demo-scratch" },
      {
        envMode: "local",
        startFromOrigin: false,
        prompt: expect.stringContaining('"io": "severe"'),
      },
    ],
  ]);
  expect(state.forceStops).toEqual([]);
});
