import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import * as Option from "effect/Option";

import { usePreparedConnection } from "../../state/session";
import { useSettingsScope } from "./SettingsScopeContext";

/** The connection of the one environment the settings page is on; the icon lives on its server. */
export function useAutoIconConnection(): PreparedConnection | null {
  const { target } = useSettingsScope();
  return Option.getOrNull(usePreparedConnection(target?.environmentId ?? null));
}
