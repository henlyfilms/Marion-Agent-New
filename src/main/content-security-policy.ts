export function developmentOrigin(url: string | undefined): string | null {
  const parsed = url ? URL.parse(url) : null;
  if (!parsed || !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) return null;
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
}

function codeOrigins(ports: readonly number[]): string[] {
  return ports
    .filter((port) => Number.isInteger(port) && port > 0 && port <= 65_535)
    .map((port) => new URL(`http://127.0.0.1:${port}`).origin);
}

export function allowCodeFrame(url: string, ports: readonly number[], active: string | null): boolean {
  const origin = URL.parse(url)?.origin;
  return origin !== undefined && codeOrigins(ports).includes(origin) && origin === active;
}

export function buildContentSecurityPolicy(
  packaged: boolean,
  ports: readonly number[] = [],
  rendererUrl?: string,
): string {
  const development = packaged ? null : developmentOrigin(rendererUrl);
  const developmentSources = development ? ` ${development} ${development.replace(/^http/u, "ws")}` : "";
  const developmentImageSources = development ? ` ${development}` : "";
  const frames = codeOrigins(ports)
    .map((origin) => ` ${origin}`)
    .join("");

  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: marion-attachment: marion-remote-attachment: marion-avatar: marion-remote-avatar: marion-server-logo: marion-remote-server-logo: https:${developmentImageSources}`,
    "font-src 'self' data:",
    "media-src 'self' blob: marion-attachment: marion-remote-attachment:",
    `connect-src 'self' marion-attachment: marion-remote-attachment:${developmentSources}`,
    "object-src 'none'",
    `frame-src 'self' marion-attachment: marion-remote-attachment: marion-visual: marion-remote-visual:${frames}`,
    "base-uri 'none'",
  ].join("; ");
}
