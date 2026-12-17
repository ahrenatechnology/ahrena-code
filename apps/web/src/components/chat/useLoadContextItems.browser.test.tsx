import { ContextWindowDetailError, EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import type { LoadContextItems } from "./ThreadDetailsContext";
import { ContextItemsLoadError } from "./ThreadDetailsContext.logic";
import { useLoadContextItems } from "./useLoadContextItems";

const request = vi.fn();

vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: () => request,
}));

const ENVIRONMENT_ID = EnvironmentId.make("load-items-env");
const THREAD_ID = ThreadId.make("load-items-thread");
const PROVIDER_TEXT = "provider-error-text-that-must-not-surface";

function Harness({ onLoader }: { onLoader: (load: LoadContextItems) => void }) {
  onLoader(useLoadContextItems(ENVIRONMENT_ID, THREAD_ID));
  return null;
}

function loaderRef() {
  const ref: { current: LoadContextItems | null } = { current: null };
  const element = <Harness onLoader={(load) => (ref.current = load)} />;
  const load: LoadContextItems = (name) => {
    if (ref.current === null) throw new Error("the hook did not render");
    return ref.current(name);
  };
  return { element, load };
}

describe("useLoadContextItems", () => {
  it("returns no items and makes no request for a row without an item category", async () => {
    request.mockReset();
    const { element, load } = loaderRef();
    await using _screen = await render(element);

    await expect(load("Messages")).resolves.toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  it("throws a generic error, without the provider's text, when the request does not succeed", async () => {
    request.mockReset();
    request.mockResolvedValue({ _tag: "Failure", cause: new Error(PROVIDER_TEXT) });
    const { element, load } = loaderRef();
    await using _screen = await render(element);

    const failure = await load("Memory files").then(
      () => null,
      (error: unknown) => error,
    );

    if (!(failure instanceof Error)) throw new Error("the loader did not throw an Error");
    expect(failure.message).not.toContain(PROVIDER_TEXT);
    expect(failure.message).toBe("The context window detail request failed");
  });

  it("maps the items of the category through contextItemOf", async () => {
    request.mockReset();
    request.mockResolvedValue({
      _tag: "Success",
      value: {
        category: "mcp_tools",
        items: [
          {
            label: "github",
            tokens: 3_100,
            children: [{ label: "create_issue", tokens: 410 }],
            omittedCount: 12,
            omittedTokens: 2_400,
          },
          { label: "filesystem", tokens: 900 },
        ],
      },
    });
    const { element, load } = loaderRef();
    await using _screen = await render(element);

    await expect(load("MCP tools")).resolves.toEqual([
      {
        label: "github",
        tokens: 3_100,
        children: [{ label: "create_issue", tokens: 410 }],
        omittedCount: 12,
        omittedTokens: 2_400,
      },
      { label: "filesystem", tokens: 900 },
    ]);
    expect(request).toHaveBeenCalledWith({
      environmentId: ENVIRONMENT_ID,
      input: { threadId: THREAD_ID, category: "mcp_tools" },
    });
  });

  it.each([
    ["session_closed", "session_closed"],
    ["unsupported", "unsupported"],
    ["unavailable", "failed"],
  ] as const)(
    "#329/AC-2: a %s answer of the server reaches the block as the %s failure",
    async (reason, failure) => {
      request.mockReset();
      request.mockResolvedValue({
        _tag: "Failure",
        cause: Cause.fail(new ContextWindowDetailError({ reason })),
      });
      const { element, load } = loaderRef();
      await using _screen = await render(element);

      const thrown = await load("Memory files").then(
        () => null,
        (error: unknown) => error,
      );

      expect(thrown).toBeInstanceOf(ContextItemsLoadError);
      expect(thrown).toMatchObject({ reason: failure });
    },
  );

  it("#329/AC-2: a failure that is not a server answer is a retryable failure", async () => {
    request.mockReset();
    request.mockResolvedValue({ _tag: "Failure", cause: Cause.fail(new Error(PROVIDER_TEXT)) });
    const { element, load } = loaderRef();
    await using _screen = await render(element);

    const thrown = await load("Memory files").then(
      () => null,
      (error: unknown) => error,
    );

    expect(thrown).toMatchObject({ reason: "failed" });
    expect(String((thrown as Error).message)).not.toContain(PROVIDER_TEXT);
  });
});
