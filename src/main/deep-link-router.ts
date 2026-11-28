import { isAgentTemplateId, OPENBOT_AGENT_TEMPLATE_HOST } from "@openbot/contracts/agent-template-links";
import {
  isMarketplaceAgentId,
  isMarketplaceSkillSlug,
  type MarketplaceListingLink,
  OPENBOT_MARKETPLACE_HOST,
} from "@openbot/contracts/marketplace-links";
import { isPluginSlug, OPENBOT_PLUGIN_HOST } from "@openbot/contracts/plugin-links";

export type DeepLink =
  | { kind: "plugin"; slug: string }
  | { kind: "agent-template"; id: string }
  | { kind: "marketplace"; link: MarketplaceListingLink }
  | { kind: "mcp-auth"; state: string; code: string };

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
  const [first, second] = segments;
  if (url.hostname === OPENBOT_PLUGIN_HOST && segments.length === 1 && first && isPluginSlug(first))
    return { kind: "plugin", slug: first };
  if (url.hostname === OPENBOT_AGENT_TEMPLATE_HOST && segments.length === 1 && first && isAgentTemplateId(first))
    return { kind: "agent-template", id: first };
  if (url.hostname === OPENBOT_MARKETPLACE_HOST && segments.length === 2 && second) {
    if (first === "agents" && isMarketplaceAgentId(second))
      return { kind: "marketplace", link: { kind: "agent", id: second } };
    if (first === "skills" && isMarketplaceSkillSlug(second))
      return { kind: "marketplace", link: { kind: "skill", id: second } };
  }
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
