import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { useEffect, useState } from "react";

import { autoIconRequests } from "./autoIconRequests";

type Fetched = {
  readonly prepared: PreparedConnection;
  readonly revision: string;
  readonly url: string | null;
};

// One read per connection and revision, shared by every surface that shows the icon.
const reads = new WeakMap<PreparedConnection, Map<string, Promise<Blob | null>>>();

function readIcon(prepared: PreparedConnection, revision: string): Promise<Blob | null> {
  let byRevision = reads.get(prepared);
  if (byRevision === undefined) reads.set(prepared, (byRevision = new Map()));
  const cached = byRevision.get(revision);
  if (cached !== undefined) return cached;
  const read = autoIconRequests.image(prepared);
  byRevision.set(revision, read);
  // A failed read is tried again by the next surface that shows the icon.
  read.catch(() => byRevision.delete(revision));
  return read;
}

/**
 * A blob URL for Auto's applied icon, refetched when `revision` changes; `null` for the default.
 * The image needs the bearer token, which a plain `<img src>` would not send.
 */
export function useAutoIconUrl(
  prepared: PreparedConnection | null,
  revision: string,
): string | null {
  const [fetched, setFetched] = useState<Fetched | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The icon is read from the environment server with its bearer token, and the blob URL it yields is released when the revision or the connection changes.
  useEffect(() => {
    if (prepared === null || revision === "") return;
    let objectUrl: string | null = null;
    let live = true;
    readIcon(prepared, revision)
      .then((blob) => {
        if (!live) return;
        objectUrl = blob === null ? null : URL.createObjectURL(blob);
        setFetched({ prepared, revision, url: objectUrl });
      })
      // The default icon stays when the custom one cannot be read.
      .catch(() => live && setFetched({ prepared, revision, url: null }));
    return () => {
      live = false;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [prepared, revision]);
  return fetched !== null && fetched.prepared === prepared && fetched.revision === revision
    ? fetched.url
    : null;
}
