import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import { sendThreadTagChange, ThreadTagsEditor } from "./ThreadTagsDialog";
import { toastManager } from "./ui/toast";

const environmentId = EnvironmentId.make("environment-1");
const threadId = ThreadId.make("thread-1");
const detail = "provider rejected the write: account 4242 over quota";

describe("ThreadTagsDialog", () => {
  it("sends a tag once however often it is submitted, and a failed save shows only the generic message", async () => {
    const toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const saved = Promise.withResolvers<boolean>();
    const save = vi.fn(() => saved.promise);
    await using screen = await render(
      <ThreadTagsEditor tags={[]} otherTags={[]} save={save} onClose={vi.fn()} />,
    );

    await screen.getByRole("textbox").fill("cliente-x");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Enter}");
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ tag: "cliente-x", tagged: true });

    await act(() => saved.resolve(false));
    await expect.element(screen.getByText("Saving tag…")).not.toBeInTheDocument();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(toast.mock.calls)).not.toContain("4242");
    expect(document.body.textContent).not.toContain("4242");
    toast.mockRestore();
  });

  it("logs a failed change as named fields, without what the failure said", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const saved = await sendThreadTagChange(async () => ({ ok: false, error: new Error(detail) }), {
      environmentId,
      threadId,
      tag: "cliente-x",
      tagged: true,
    });
    expect(saved).toBe(false);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("4242");
    expect(warn.mock.calls[0]?.[1]).toMatchObject({
      operation: "thread-tags-update",
      environmentId,
      threadId,
      errorType: "error",
    });
    warn.mockRestore();
  });
});
