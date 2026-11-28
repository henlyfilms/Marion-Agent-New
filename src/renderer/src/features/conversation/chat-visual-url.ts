import { isChatVisualMimeType } from "@marion/contracts/chat-visual";

export function chatVisualPageUrl(previewUrl: string | null | undefined): string | undefined {
  if (!previewUrl) return undefined;
  const local = /^marion-attachment:\/\/file\/([^/?#]+)$/.exec(previewUrl);
  if (local) return `marion-visual://file/${local[1]}`;
  const remote = /^marion-remote-attachment:\/\/([^/?#]+)\/([^/?#]+)$/.exec(previewUrl);
  if (remote) return `marion-remote-visual://${remote[1]}/${remote[2]}`;
  return undefined;
}

export function htmlAttachmentPageUrl(
  attachment: { mimeType: string; previewUrl: string | null } | null | undefined,
): string | undefined {
  return attachment && isChatVisualMimeType(attachment.mimeType) ? chatVisualPageUrl(attachment.previewUrl) : undefined;
}
