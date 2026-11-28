import { isPluginSlug, MARION_PLUGIN_HOST } from "@marion/contracts/plugin-links";

export type DeepLink = { kind: "plugin"; slug: string } | { kind: "mcp-auth"; state: string; code: string };

export const APP_URL_SCHEME = "marion-agent";

export const MCP_OAUTH_REDIRECT_URL = `${APP_URL_SCHEME}://mcp-auth`;

const MCP_OAUTH_HOST = "mcp-auth";

export function parseDeepLink(value: string): DeepLink | null {
  const url = appUrl(value);
  if (!url) return null;
  if (url.hostname === MCP_OAUTH_HOST) return mcpAuthLink(url);
  if (url.username !== "" || url.password !== "" || url.port !== "" || url.search !== "" || url.hash !== "")
    return null;
  const segments = url.pathname.replace(/^\//u, "").split("/");
  const [first] = segments;
  if (url.hostname === MARION_PLUGIN_HOST && segments.length === 1 && first && isPluginSlug(first))
    return { kind: "plugin", slug: first };
  return null;
}

function appUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === `${APP_URL_SCHEME}:` ? url : null;
  } catch {
    return null;
  }
}

function mcpAuthLink(url: URL): DeepLink | null {
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) return null;
  return { kind: "mcp-auth", state, code };
}

export function findDeepLink(values: string[]): DeepLink | null {
  for (const value of values) {
    const link = parseDeepLink(value);
    if (link) return link;
  }
  return null;
}
