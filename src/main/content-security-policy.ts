export function buildContentSecurityPolicy(packaged: boolean): string {
  const developmentSources = packaged ? "" : " http://localhost:* ws://localhost:*";
  const developmentImageSources = packaged ? "" : " http://127.0.0.1:* http://localhost:*";

  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: marion-attachment: marion-remote-attachment: marion-avatar: marion-remote-avatar: marion-server-logo: marion-remote-server-logo: https:${developmentImageSources}`,
    "font-src 'self' data:",
    "media-src 'self' blob: marion-attachment: marion-remote-attachment:",
    `connect-src 'self' marion-attachment: marion-remote-attachment: ws://127.0.0.1:*${developmentSources}`,
    "object-src 'none'",
    "frame-src 'self' marion-attachment: marion-remote-attachment: marion-visual: marion-remote-visual: http://127.0.0.1:* http://localhost:*",
    "base-uri 'none'",
  ].join("; ");
}
