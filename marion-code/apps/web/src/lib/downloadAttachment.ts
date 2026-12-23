import { resolveAssetUrl } from "@marion-code/client-runtime/state/assets";
import { executeAtomQuery } from "@marion-code/client-runtime/state/runtime";
import type { EnvironmentId } from "@marion-code/contracts";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { assetEnvironment } from "../state/assets";
import { readPreparedConnection } from "../state/session";

export async function downloadAttachmentBlob(url: string): Promise<Blob | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    return response.ok ? await response.blob() : null;
  } catch {
    return null;
  }
}

/** The bytes of a file that was uploaded to a computer, or null when it cannot give them. */
export async function downloadUploadedAttachment(
  environmentId: EnvironmentId,
  attachmentId: string,
): Promise<Blob | null> {
  const connection = readPreparedConnection(environmentId);
  if (connection === null) return null;
  const answer = await executeAtomQuery(
    appAtomRegistry,
    assetEnvironment.createUrl({
      environmentId,
      input: { resource: { _tag: "attachment", attachmentId } },
    }),
    { reportFailure: false, reportDefect: false, refresh: true },
  );
  if (answer._tag === "Failure") return null;
  const url = resolveAssetUrl(connection.httpBaseUrl, answer.value.relativeUrl);
  return url === null ? null : downloadAttachmentBlob(url);
}
