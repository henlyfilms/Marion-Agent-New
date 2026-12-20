import { app } from "electron";

export function developmentRendererUrl(url = process.env.ELECTRON_RENDERER_URL): string | undefined {
  if (app.isPackaged || !url) return undefined;
  const parsed = URL.parse(url);
  return parsed && (parsed.protocol === "http:" || parsed.protocol === "https:") ? url : undefined;
}

export function isTrustedRendererUrl(frameUrl: string | null | undefined, candidate?: string): boolean {
  if (!frameUrl) return false;
  try {
    const senderUrl = new URL(frameUrl);
    const developmentUrl = developmentRendererUrl(candidate);
    if (developmentUrl) return senderUrl.origin === new URL(developmentUrl).origin;
    return senderUrl.protocol === "marion-app:" && senderUrl.host === "app";
  } catch {
    return false;
  }
}
