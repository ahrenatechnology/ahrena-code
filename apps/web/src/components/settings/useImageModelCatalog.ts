import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type { ImageGenerationModel, ImageModelCatalog } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { autoIconRequests } from "./autoIconRequests";
import { useAutoIconConnection } from "./useAutoIconConnection";

/** The image models this installation can use, as the Labs rows share it. */
export interface ImageModelCatalogState {
  readonly catalog: ImageModelCatalog | "loading" | "failed";
  readonly retry: () => void;
}

type Loaded = {
  readonly prepared: PreparedConnection;
  readonly attempt: number;
  readonly catalog: ImageModelCatalog | "failed";
};

/** Loads the catalog once when Labs opens; `retry` asks again after a failure. */
export function useImageModelCatalog(): ImageModelCatalogState {
  const prepared = useAutoIconConnection();
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The catalog is read from the environment server once per connection and per Try again; a late answer to an older read is dropped.
  useEffect(() => {
    if (prepared === null) return;
    let live = true;
    autoIconRequests.models(prepared).then(
      (catalog) => live && setLoaded({ prepared, attempt, catalog }),
      () => live && setLoaded({ prepared, attempt, catalog: "failed" }),
    );
    return () => {
      live = false;
    };
  }, [prepared, attempt]);
  const current =
    loaded !== null && loaded.prepared === prepared && loaded.attempt === attempt
      ? loaded.catalog
      : "loading";
  return { catalog: current, retry: () => setAttempt((count) => count + 1) };
}

/**
 * Whether the selected model has left the catalog: its source is gone, or the source listed its
 * models without it. Unknown (loading, failed, or the source failed to list) is not unavailable.
 */
export function isModelUnavailable(
  catalog: ImageModelCatalogState["catalog"],
  selected: ImageGenerationModel | null,
): boolean {
  if (selected === null || typeof catalog === "string") return false;
  const listing = catalog.sources.find(({ source }) => source === selected.source);
  if (listing === undefined) return true;
  return listing.failure === undefined && !listing.models.some(({ id }) => id === selected.model);
}
