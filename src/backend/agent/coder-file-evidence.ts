import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { Effect } from "effect";
import { isPathInside } from "../path-containment";

const MAX_EVIDENCE_BYTES = 1024 * 1024;

export interface CoderFileEvidence {
  path: string;
  sha256: string;
}

export function coderFileMatches(folder: string, evidence: CoderFileEvidence): Effect.Effect<boolean> {
  return Effect.tryPromise(async () => {
    if (isAbsolute(evidence.path)) return false;
    const path = resolve(folder, evidence.path);
    if (path === folder || !isPathInside(folder, path) || (await realpath(path)) !== path) return false;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_EVIDENCE_BYTES) return false;
      const bytes = Buffer.alloc(stat.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset !== stat.size) return false;
      return createHash("sha256").update(bytes.subarray(0, offset)).digest("hex") === evidence.sha256;
    } finally {
      await file.close();
    }
  }).pipe(Effect.catch(() => Effect.succeed(false)));
}
