import "~/index.css";
import { page } from "vite-plus/test/browser";
import { EnvironmentId } from "@t3tools/contracts";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { auditAccessibility } from "../../../test/axe";
import { render } from "../../../test/render";
import { MemoryStorage } from "./MemoryStorage";

it("#797/AC-1 enforces model dependencies and applies only supported storage preferences", async () => {
  const id = EnvironmentId.make("synthetic");

  const yes = Atom.make(true);
  const settings = await import("../../state/memory");
  const available = {
    status: "available",
    localModelInstalled: true,
    supportsColdCompression: true,
    canEnableObservationRetention: false,
    preferences: {
      localEmbeddings: false,
      semanticDedup: false,
      coldCompression: false,
      maintenance: "daily",
      observationRetentionDays: null,
    },
  } as const;
  using _grant = vi.spyOn(settings.readMemoryPreferences, "permissionAtom").mockReturnValue(yes);
  using _write = vi.spyOn(settings.writeMemoryPreferences, "permissionAtom").mockReturnValue(yes);
  using read = vi
    .spyOn(settings.readMemoryPreferences, "run")
    .mockReturnValue(Effect.succeed(available));
  using write = vi
    .spyOn(settings.writeMemoryPreferences, "run")
    .mockReturnValue(Effect.succeed({ status: "applied" } as const));
  await using screen = await render(<MemoryStorage environmentId={id} />);
  const embeddings = screen.getByRole("switch", { name: "Local embeddings" });
  const dedup = screen.getByRole("switch", { name: "Semantic deduplication" });
  await expect.element(dedup).toBeDisabled();
  await embeddings.click();
  await dedup.click();
  await embeddings.click();
  await expect.element(dedup).not.toBeChecked();
  await expect.element(dedup).toBeDisabled();
  expect(write).not.toHaveBeenCalled();
  await embeddings.click();
  await dedup.click();
  await screen.getByRole("button", { name: "Apply" }).click();
  await expect.element(screen.getByText("Saved")).toBeVisible();
  expect(write).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    environmentId: id,
    input: {
      preferences: { ...available.preferences, localEmbeddings: true, semanticDedup: true },
    },
  });
  expect(await auditAccessibility(screen.container)).toEqual([]);
  read.mockReturnValue(
    Effect.succeed({ ...available, localModelInstalled: false, supportsColdCompression: false }),
  );
  await screen.rerender(<MemoryStorage environmentId={EnvironmentId.make("unsupported")} />);
  await expect.element(embeddings).toBeDisabled();
  await expect
    .element(screen.getByRole("switch", { name: "Compress old episodes" }))
    .toBeDisabled();
  await expect.element(dedup).toBeDisabled();
  await screen.getByRole("combobox", { name: "Maintenance frequency" }).click();
  await page.getByRole("option", { name: "Weekly" }).click();
  await screen.getByRole("button", { name: "Discard" }).click();
  await expect.element(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
  expect(write).toHaveBeenCalledTimes(1);
});
