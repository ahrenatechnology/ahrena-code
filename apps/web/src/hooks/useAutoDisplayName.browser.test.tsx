import { DEFAULT_SERVER_SETTINGS, EnvironmentId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { mergeEnvironmentSettings, useEnvironmentSettings } from "./useSettings";
import { useAutoDisplayName } from "./useAutoDisplayName";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the environment settings atom needs a live connection; the test feeds the hook real merged settings instead.
vi.mock(import("./useSettings"), { spy: true });

const environmentId = EnvironmentId.make("environment-a");

function Probe() {
  return <p data-testid="name">{useAutoDisplayName(environmentId)}</p>;
}

// A hook probe needs no route, so every render passes `router: false`.
function setup(autoDisplayName: string) {
  vi.mocked(useEnvironmentSettings).mockImplementation(((
    id: EnvironmentId,
    select?: (settings: unknown) => unknown,
  ) => {
    expect(id).toBe(environmentId);
    const settings = mergeEnvironmentSettings(
      { ...DEFAULT_SERVER_SETTINGS, autoDisplayName },
      DEFAULT_CLIENT_SETTINGS,
    );
    return select ? select(settings) : settings;
  }) as never);
}

describe("useAutoDisplayName", () => {
  it("resolves the stored name of the environment", async () => {
    setup("Ada");
    await using screen = await render(<Probe />, { router: false });
    await expect.element(screen.getByTestId("name")).toHaveTextContent("Ada");
  });

  it("falls back to Ahrena Auto when the name is empty", async () => {
    setup("");
    await using screen = await render(<Probe />, { router: false });
    await expect.element(screen.getByTestId("name")).toHaveTextContent("Ahrena Auto");
  });
});
