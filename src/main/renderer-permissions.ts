import { developmentRendererUrl, isTrustedRendererUrl } from "./trusted-renderer";

interface RendererPermissionDetails {
  mediaType?: string;
}

export interface EmbeddedMarionCodeFrame {
  readonly topLevelUrl: string | null | undefined;
  readonly marionCodeOrigin: string | null;
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function isEmbeddedMarionCode(
  requestingUrl: string,
  embedded: EmbeddedMarionCodeFrame | undefined,
  developmentUrl: string | undefined,
): boolean {
  if (!embedded?.marionCodeOrigin) return false;
  if (originOf(requestingUrl) !== embedded.marionCodeOrigin) return false;
  return isTrustedRendererUrl(embedded.topLevelUrl, developmentUrl);
}

function isEmbeddedClipboardPermission(permission: string): boolean {
  return permission === "clipboard-sanitized-write" || permission === "clipboard-read";
}

function isAudioOnly(mediaTypes: readonly string[]): boolean {
  return mediaTypes.length > 0 && mediaTypes.every((mediaType) => mediaType === "audio");
}

export function canCheckRendererPermission(
  permission: string,
  requestingOrigin: string,
  details: RendererPermissionDetails,
  developmentUrl = developmentRendererUrl(),
  embedded?: EmbeddedMarionCodeFrame,
): boolean {
  if (isEmbeddedMarionCode(requestingOrigin, embedded, developmentUrl)) {
    return isEmbeddedClipboardPermission(permission) || (permission === "media" && details.mediaType === "audio");
  }
  if (!isTrustedRendererUrl(requestingOrigin, developmentUrl)) return false;
  if (permission === "clipboard-sanitized-write" || permission === "geolocation") return true;
  return permission === "media" && details.mediaType === "audio";
}

interface RendererPermissionRequest {
  requestingUrl: string;
  isMainFrame: boolean;
  mediaTypes?: readonly string[];
}

export function canRequestRendererPermission(
  permission: string,
  request: RendererPermissionRequest,
  developmentUrl = developmentRendererUrl(),
  embedded?: EmbeddedMarionCodeFrame,
): boolean {
  const mediaTypes = request.mediaTypes ?? [];
  if (!request.isMainFrame && isEmbeddedMarionCode(request.requestingUrl, embedded, developmentUrl)) {
    return isEmbeddedClipboardPermission(permission) || (permission === "media" && isAudioOnly(mediaTypes));
  }
  if (!request.isMainFrame || !isTrustedRendererUrl(request.requestingUrl, developmentUrl)) return false;
  if (permission === "clipboard-sanitized-write" || permission === "geolocation") return true;
  return permission === "media" && isAudioOnly(mediaTypes);
}
