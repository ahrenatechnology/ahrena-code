import {
  AHRENA_PROJECT_FILE_NAME,
  type EnvironmentId,
  type AhrenaProjectFile,
  type AhrenaProjectFileScript,
} from "@t3tools/contracts";
import { parseAhrenaProjectFile } from "@t3tools/shared/ahrenaProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<AhrenaProjectFileScript> = [];

export interface AhrenaProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: AhrenaProjectFile | null;
  scripts: ReadonlyArray<AhrenaProjectFileScript>;
  refresh: () => void;
}

export function useAhrenaProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): AhrenaProjectFileState {
  const query = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    AHRENA_PROJECT_FILE_NAME,
    cwd !== null,
  );
  const contents = query.data && !query.data.truncated ? query.data.contents : null;
  const isPending = query.isPending;
  const refresh = query.refresh;
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
      refresh,
    } as const;
  }
  const file = parseAhrenaProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS, refresh } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS, refresh } as const;
}
