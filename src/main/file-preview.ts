import { readFile, realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { attachmentMimeTypeForName } from "@marion/contracts/attachment-files";
import { isChatVisualMimeType } from "@marion/contracts/chat-visual";
import { ATTACHMENT_LIMITS } from "@marion/contracts/input-limits";
import { filePreviewKindForFile } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { attachmentCall } from "../backend/attachment-effects";
import { filePreviewPages } from "./file-preview-pages";

function mimeTypeForName(name: string) {
  return attachmentMimeTypeForName(name);
}

export const localFilePreview = Effect.fn("FilePreview.local")(function* (
  path: string,
  name: string,
  size: number,
  generation: number,
  maxBytes: number = ATTACHMENT_LIMITS.fileBytes,
) {
  const mimeType = mimeTypeForName(name);
  const kind = size > Math.min(maxBytes, ATTACHMENT_LIMITS.fileBytes) ? "none" : filePreviewKindForFile(name, mimeType);
  const bytes = kind === "none" ? null : new Uint8Array(yield* attachmentCall(() => readFile(path)));
  const folder =
    bytes && isChatVisualMimeType(mimeType)
      ? yield* attachmentCall(() => realpath(dirname(path))).pipe(Effect.orElseSucceed(() => undefined))
      : undefined;
  const pageUrl = bytes ? filePreviewPages.add(mimeType, bytes, generation, folder, name) : undefined;
  return {
    name,
    size,
    mimeType,
    previewKind: kind,
    bytes,
    ...(pageUrl ? { pageUrl } : {}),
  };
});
