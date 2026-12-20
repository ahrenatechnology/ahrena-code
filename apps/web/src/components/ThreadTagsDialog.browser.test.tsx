import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { Cause } from "effect";
import { AsyncResult } from "effect/reactivity";

import { act, fakeTimers, render } from "../../test/render";
import {
  sendThreadTagChange,
  threadTagSaveResult,
  ThreadTagsEditor,
  type ThreadTagSaveResult,
} from "./ThreadTagsDialog";
import { toastManager } from "./ui/toast";

const environmentId = EnvironmentId.make("environment-1");
const threadId = ThreadId.make("thread-1");
const detail = "provider rejected the write: account 4242 over quota";

const editor = (
  tags: ReadonlyArray<string>,
  save: (change: { tag: string; tagged: boolean }) => Promise<ThreadTagSaveResult>,
) => <ThreadTagsEditor tags={tags} otherTags={[]} save={save} onClose={vi.fn()} />;

describe("ThreadTagsDialog", () => {
  it("sends a tag once however often it is submitted, and a failed save says what the server said", async () => {
    const toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const saved = Promise.withResolvers<ThreadTagSaveResult>();
    const save = vi.fn(() => saved.promise);
    await using _screen = await render(editor([], save));

    await page.getByRole("textbox").fill("cliente-x");
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{Enter}");
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ tag: "cliente-x", tagged: true });

    await act(() => saved.resolve({ ok: false, error: new Error("Chat is gone") }));
    await expect.element(page.getByLabelText("Saving tag…")).not.toBeInTheDocument();
    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast.mock.calls[0]?.[0]).toMatchObject({ description: "Chat is gone" });
    toast.mockRestore();
  });

  it("falls back to the generic message when the failure says nothing", async () => {
    const toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    await using _screen = await render(editor([], async () => ({ ok: false, error: undefined })));
    await page.getByRole("textbox").fill("cliente-x");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(toast.mock.calls[0]?.[0]).toMatchObject({
        description: "Check the connection and try again.",
      }),
    );
    toast.mockRestore();
  });

  it("says to check the connection when the save was only interrupted, and keeps a real error's message", async () => {
    const toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const failures = [
      AsyncResult.failure(Cause.interrupt(1)),
      AsyncResult.fail(new Error("Chat is gone")),
    ];
    await using _screen = await render(
      editor([], async () => threadTagSaveResult(failures.shift() ?? AsyncResult.success(null))),
    );
    const input = page.getByRole("textbox");
    await input.fill("cliente-x");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
    expect(toast.mock.calls[0]?.[0]).toMatchObject({
      description: "Check the connection and try again.",
    });
    await input.fill("cliente-y");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
    expect(toast.mock.calls[1]?.[0]).toMatchObject({ description: "Chat is gone" });
    toast.mockRestore();
  });

  it("clears the draft when the add is sent and puts it back on failure only into an empty input", async () => {
    const toast = vi.spyOn(toastManager, "add").mockReturnValue("toast");
    const first = Promise.withResolvers<ThreadTagSaveResult>();
    const save = vi.fn(() => first.promise);
    await using _screen = await render(editor([], save));
    const input = page.getByRole("textbox");

    await input.fill("cliente-x");
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveValue("");

    await act(() => first.resolve({ ok: false, error: undefined }));
    await expect.element(input).toHaveValue("cliente-x");

    const second = Promise.withResolvers<ThreadTagSaveResult>();
    save.mockImplementation(() => second.promise);
    await userEvent.keyboard("{Enter}");
    await input.fill("urgente");
    await act(() => second.resolve({ ok: false, error: undefined }));
    await expect.element(input).toHaveValue("urgente");
    toast.mockRestore();
  });

  it("shows no already-has warning when the chat's tags arrive before the save resolves", async () => {
    const saved = Promise.withResolvers<ThreadTagSaveResult>();
    await using screen = await render(editor([], () => saved.promise));
    await page.getByRole("textbox").fill("cliente-x");
    await userEvent.keyboard("{Enter}");
    await screen.rerender(editor(["cliente-x"], () => saved.promise));
    await expect
      .element(page.getByText("This chat already has the tag", { exact: false }))
      .not.toBeInTheDocument();
    await act(() => saved.resolve({ ok: true }));
  });

  it("keeps a saved tag pending until the chat's tags show it", async () => {
    const saved = Promise.withResolvers<ThreadTagSaveResult>();
    await using screen = await render(editor([], () => saved.promise));
    await page.getByRole("textbox").fill("cliente-x");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByLabelText("Saving tag…")).toBeInTheDocument();

    using _timers = fakeTimers();
    await act(() => saved.resolve({ ok: true }));
    await expect.element(page.getByLabelText("Saving tag…")).toBeInTheDocument();

    await screen.rerender(editor(["cliente-x"], () => saved.promise));
    await expect.element(page.getByLabelText("Saving tag…")).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Remove tag cliente-x" })).toBeEnabled();
  });

  it("releases a saved tag the chat never reports", async () => {
    const saved = Promise.withResolvers<ThreadTagSaveResult>();
    await using _screen = await render(editor([], () => saved.promise));
    await page.getByRole("textbox").fill("cliente-x");
    await userEvent.keyboard("{Enter}");

    using _timers = fakeTimers();
    await act(() => saved.resolve({ ok: true }));
    await expect.element(page.getByLabelText("Saving tag…")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await expect.element(page.getByLabelText("Saving tag…")).not.toBeInTheDocument();
  });

  it("logs a failed change as named fields, without what the failure said", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const result = await sendThreadTagChange(
      async () => ({ ok: false, error: new Error(detail) }),
      { environmentId, threadId, tag: "cliente-x", tagged: true },
    );
    expect(result.ok).toBe(false);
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
