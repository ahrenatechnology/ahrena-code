import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import type { ReactElement, ReactNode } from "react";

import { useEnvironmentSettings } from "../hooks/useSettings";
import { usePreparedConnection } from "../state/session";
import { useAutoIconUrl } from "./settings/useAutoIconUrl";

/**
 * Auto's custom icon on the surfaces of a chat's environment, or `fallback` while none is applied.
 * An empty `autoIconRevision` is the default icon, so nothing is fetched.
 */
export function AutoPortrait(props: {
  environmentId: EnvironmentId;
  className: string;
  fallback?: ReactNode;
}): ReactElement | null {
  const revision = useEnvironmentSettings(props.environmentId, (s) => s.autoIconRevision);
  const prepared = Option.getOrNull(usePreparedConnection(props.environmentId));
  const url = useAutoIconUrl(prepared, revision);
  if (url === null) return <>{props.fallback ?? null}</>;
  return <img src={url} alt="" decoding="async" className={props.className} />;
}
