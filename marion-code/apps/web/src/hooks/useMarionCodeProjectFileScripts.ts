import {
  MARION_CODE_PROJECT_FILE_NAME,
  type EnvironmentId,
  type MarionCodeProjectFile,
  type MarionCodeProjectFileScript,
} from "@marion-code/contracts";
import { parseMarionCodeProjectFile } from "@marion-code/shared/marionCodeProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<MarionCodeProjectFileScript> = [];

export interface MarionCodeProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: MarionCodeProjectFile | null;
  scripts: ReadonlyArray<MarionCodeProjectFileScript>;
  refresh: () => void;
}

export function useMarionCodeProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): MarionCodeProjectFileState {
  const query = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    MARION_CODE_PROJECT_FILE_NAME,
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
  const file = parseMarionCodeProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS, refresh } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS, refresh } as const;
}
