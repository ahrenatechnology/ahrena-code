import "~/index.css";
import { page } from "vite-plus/test/browser";
import {
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
  EnvironmentId,
} from "@t3tools/contracts";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { auditAccessibility } from "../../../test/axe";
import { render } from "../../../test/render";
import { MemoryStorage } from "./MemoryStorage";

const MODEL_SIZE = 90_000_000;
type ModelState = "missing" | "installing" | "verifying" | "installed";
type ModelFailure =
  | "cancelled"
  | "download_failed"
  | "verification_failed"
  | "storage_unavailable"
  | "in_use";
function modelStatus(state: ModelState, downloaded = 0, reason: ModelFailure | null = null) {
  return {
    model: "all-MiniLM-L6-v2",
    state,
    size: MODEL_SIZE,
    downloaded,
    failure: reason ? { reason, correlationId: "00000000-0000-4000-8000-000000000000" } : null,
  } as const;
}
const preferences = {
  status: "available",
  localModelInstalled: false,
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
function deferred<A>() {
  let resolve!: (value: A) => void;
  const promise = new Promise<A>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function grant(allowed: boolean) {
  const settings = await import("../../state/memory");
  const value = Atom.make(allowed);
  return [
    vi.spyOn(settings.readMemoryPreferences, "permissionAtom").mockReturnValue(Atom.make(true)),
    vi.spyOn(settings.writeMemoryPreferences, "permissionAtom").mockReturnValue(value),
    vi.spyOn(settings.installMemoryEmbeddingModel, "permissionAtom").mockReturnValue(value),
    vi.spyOn(settings.cancelMemoryEmbeddingModelInstall, "permissionAtom").mockReturnValue(value),
    vi.spyOn(settings.removeMemoryEmbeddingModel, "permissionAtom").mockReturnValue(value),
  ];
}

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
  using model = vi
    .spyOn(settings.readMemoryEmbeddingModel, "run")
    .mockReturnValue(Effect.succeed(modelStatus("installed")));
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
  model.mockReturnValue(Effect.succeed(modelStatus("missing")));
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

it("#1098/AC-1 #1098/AC-2 installs the local model with progress, then enables embeddings", async () => {
  const id = EnvironmentId.make("synthetic");
  const settings = await import("../../state/memory");
  const grants = await grant(true);
  using _read = vi
    .spyOn(settings.readMemoryPreferences, "run")
    .mockReturnValue(Effect.succeed(preferences));
  using write = vi
    .spyOn(settings.writeMemoryPreferences, "run")
    .mockReturnValue(Effect.succeed({ status: "applied" } as const));
  using model = vi
    .spyOn(settings.readMemoryEmbeddingModel, "run")
    .mockReturnValue(Effect.succeed(modelStatus("missing")));
  const finished = deferred<ReturnType<typeof modelStatus>>();
  using install = vi
    .spyOn(settings.installMemoryEmbeddingModel, "run")
    .mockReturnValue(Effect.promise(() => finished.promise));
  using remove = vi
    .spyOn(settings.removeMemoryEmbeddingModel, "run")
    .mockReturnValue(Effect.succeed(modelStatus("missing")));
  await using screen = await render(<MemoryStorage environmentId={id} />);
  const embeddings = screen.getByRole("switch", { name: "Local embeddings" });
  const dedup = screen.getByRole("switch", { name: "Semantic deduplication" });
  await expect.element(screen.getByText("86 MB · Not installed")).toBeVisible();
  await expect.element(embeddings).toBeDisabled();
  model.mockReturnValue(Effect.succeed(modelStatus("installing", MODEL_SIZE / 2)));
  await screen.getByRole("button", { name: "Install local model" }).click();
  expect(install).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    environmentId: id,
    input: {},
  });
  await expect
    .element(screen.getByRole("progressbar", { name: "all-MiniLM-L6-v2 download progress" }))
    .toHaveAttribute("aria-valuenow", "50");
  await expect
    .element(screen.getByRole("button", { name: "Cancel local model install" }))
    .toBeEnabled();
  await expect.element(embeddings).toBeDisabled();
  model.mockReturnValue(Effect.succeed(modelStatus("installed", MODEL_SIZE)));
  finished.resolve(modelStatus("installed", MODEL_SIZE));
  await expect.element(screen.getByText("86 MB · Installed")).toBeVisible();
  await embeddings.click();
  await dedup.click();
  await screen.getByRole("button", { name: "Apply" }).click();
  await expect.element(screen.getByText("Saved")).toBeVisible();
  expect(write).toHaveBeenLastCalledWith(expect.anything(), {
    environmentId: id,
    input: {
      preferences: { ...preferences.preferences, localEmbeddings: true, semanticDedup: true },
    },
  });
  await expect.element(screen.getByRole("button", { name: "Remove local model" })).toBeDisabled();
  await embeddings.click();
  await screen.getByRole("button", { name: "Apply" }).click();
  await expect.element(screen.getByRole("button", { name: "Remove local model" })).toBeEnabled();
  expect(write).toHaveBeenLastCalledWith(expect.anything(), {
    environmentId: id,
    input: { preferences: preferences.preferences },
  });
  expect(remove).not.toHaveBeenCalled();
  expect(await auditAccessibility(screen.container)).toEqual([]);
  await screen.getByRole("button", { name: "Remove local model" }).click();
  await expect.element(screen.getByRole("button", { name: "Install local model" })).toBeVisible();
  await expect.element(embeddings).toBeDisabled();
  for (const spy of grants) spy.mockRestore();
});

it("#1098/AC-3 a cancelled or failed install leaves both switches disabled and shows why", async () => {
  const id = EnvironmentId.make("synthetic");
  const settings = await import("../../state/memory");
  const grants = await grant(true);
  using _read = vi
    .spyOn(settings.readMemoryPreferences, "run")
    .mockReturnValue(Effect.succeed(preferences));
  using model = vi
    .spyOn(settings.readMemoryEmbeddingModel, "run")
    .mockReturnValue(Effect.succeed(modelStatus("missing")));
  const finished = deferred<ReturnType<typeof modelStatus>>();
  using install = vi
    .spyOn(settings.installMemoryEmbeddingModel, "run")
    .mockReturnValue(Effect.promise(() => finished.promise));
  using cancel = vi
    .spyOn(settings.cancelMemoryEmbeddingModelInstall, "run")
    .mockReturnValue(Effect.succeed(modelStatus("missing", 0, "cancelled")));
  using warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await using screen = await render(<MemoryStorage environmentId={id} />);
  const embeddings = screen.getByRole("switch", { name: "Local embeddings" });
  const dedup = screen.getByRole("switch", { name: "Semantic deduplication" });
  model.mockReturnValue(Effect.succeed(modelStatus("installing", 1)));
  await screen.getByRole("button", { name: "Install local model" }).click();
  model.mockReturnValue(Effect.succeed(modelStatus("missing", 0, "cancelled")));
  await screen.getByRole("button", { name: "Cancel local model install" }).click();
  finished.resolve(modelStatus("missing", 0, "cancelled"));
  expect(cancel).toHaveBeenCalledOnce();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Install cancelled. Nothing was changed.");
  await expect.element(embeddings).toBeDisabled();
  await expect.element(dedup).toBeDisabled();

  install.mockReturnValue(Effect.succeed(modelStatus("missing", 0, "verification_failed")));
  model.mockReturnValue(Effect.succeed(modelStatus("missing", 0, "verification_failed")));
  await screen.getByRole("button", { name: "Install local model" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The downloaded files did not match the expected model. Try again.");
  await expect.element(embeddings).toBeDisabled();
  await expect.element(dedup).toBeDisabled();

  install.mockReturnValue(
    Effect.fail(
      new EnvironmentAuthorizationError({
        message: "EACCES /srv/models/secret-path",
        requiredScope: AuthSettingsWriteScope,
      }),
    ),
  );
  await screen.getByRole("button", { name: "Install local model" }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent(
      "Could not reach the environment. Check the model's status before trying again.",
    );
  expect(screen.container.textContent).not.toContain("EACCES");
  expect(screen.container.textContent).not.toContain("secret-path");
  expect(warn).toHaveBeenCalledWith({ operation: "embedding-model:install", category: "command" });
  await expect.element(embeddings).toBeDisabled();
  await expect.element(dedup).toBeDisabled();
  for (const spy of grants) spy.mockRestore();
});

it("#1098/AC-4 shows the model without controls when the server denies installing it", async () => {
  const id = EnvironmentId.make("synthetic");
  const settings = await import("../../state/memory");
  const grants = await grant(false);
  using _read = vi
    .spyOn(settings.readMemoryPreferences, "run")
    .mockReturnValue(Effect.succeed(preferences));
  using model = vi
    .spyOn(settings.readMemoryEmbeddingModel, "run")
    .mockReturnValue(Effect.succeed(modelStatus("missing")));
  await using screen = await render(<MemoryStorage environmentId={id} />);
  await expect.element(screen.getByText("86 MB · Not installed")).toBeVisible();
  expect(model).toHaveBeenCalledWith(expect.anything(), { environmentId: id, input: {} });
  expect(screen.getByRole("button", { name: "Install local model" }).query()).toBeNull();
  model.mockReturnValue(Effect.succeed(modelStatus("installed", MODEL_SIZE)));
  await screen.rerender(<MemoryStorage environmentId={EnvironmentId.make("installed")} />);
  await expect.element(screen.getByText("86 MB · Installed")).toBeVisible();
  expect(screen.getByRole("button", { name: "Remove local model" }).query()).toBeNull();
  for (const spy of grants) spy.mockRestore();
});
