import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import type { AgentAvatarName } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { autoIconRequests } from "./autoIconRequests";

type Fetched = {
  readonly prepared: PreparedConnection;
  readonly key: string;
  readonly url: string | null;
};

/** Auto, whose image is the Auto icon, or a catalog agent with a custom avatar. */
export type AvatarOwner = "auto" | AgentAvatarName;

// One read per connection, owner and revision, shared by every surface that shows the image.
const reads = new WeakMap<PreparedConnection, Map<string, Promise<Blob | null>>>();

function readImage(
  prepared: PreparedConnection,
  owner: AvatarOwner,
  key: string,
): Promise<Blob | null> {
  let byKey = reads.get(prepared);
  if (byKey === undefined) reads.set(prepared, (byKey = new Map()));
  const cached = byKey.get(key);
  if (cached !== undefined) return cached;
  const read =
    owner === "auto"
      ? autoIconRequests.image(prepared)
      : autoIconRequests.agentImage(prepared, owner);
  byKey.set(key, read);
  // A failed read is tried again by the next surface that shows the image.
  read.catch(() => byKey.delete(key));
  return read;
}

/**
 * A blob URL for an applied custom image, refetched when `revision` changes; `null` without one.
 * The image needs the bearer token, which a plain `<img src>` would not send.
 */
export function useCustomAvatarUrl(
  prepared: PreparedConnection | null,
  owner: AvatarOwner,
  revision: string,
): string | null {
  const [fetched, setFetched] = useState<Fetched | null>(null);
  const key = revision === "" ? "" : `${owner}:${revision}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The image is read from the environment server with its bearer token, and the blob URL it yields is released when the revision or the connection changes.
  useEffect(() => {
    if (prepared === null || key === "") return;
    let objectUrl: string | null = null;
    let live = true;
    readImage(prepared, owner, key)
      .then((blob) => {
        if (!live) return;
        objectUrl = blob === null ? null : URL.createObjectURL(blob);
        setFetched({ prepared, key, url: objectUrl });
      })
      // The drawn image stays when the custom one cannot be read.
      .catch(() => live && setFetched({ prepared, key, url: null }));
    return () => {
      live = false;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [prepared, owner, key]);
  return fetched !== null && fetched.prepared === prepared && fetched.key === key
    ? fetched.url
    : null;
}

/** A blob URL for Auto's applied icon; `null` for the default. */
export const useAutoIconUrl = (prepared: PreparedConnection | null, revision: string) =>
  useCustomAvatarUrl(prepared, "auto", revision);
