export const OPENBOT_AGENT_TEMPLATE_HOST = "agents";
const OPENBOT_AGENT_TEMPLATE_PATH_PREFIX = "/agents/";

const AGENT_TEMPLATE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/u;

export function isAgentTemplateId(value: string): boolean {
  return AGENT_TEMPLATE_ID_PATTERN.test(value);
}

export function isAgentTemplateShareOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      url.protocol === "http:" &&
      (url.hostname === "127.0.0.1" || url.hostname === "localhost") &&
      url.origin === origin
    );
  } catch {
    return false;
  }
}

export function agentTemplateShareOrigin(apiOrigin: string): string {
  if (!isAgentTemplateShareOrigin(apiOrigin)) throw new Error("Agent links are not available in Marion Agent.");
  return apiOrigin;
}

export function createAgentTemplateShareUrl(id: string, origin: string): string {
  assertAgentTemplateId(id);
  if (!isAgentTemplateShareOrigin(origin)) throw new Error("The agent link origin is invalid.");
  return `${origin}${OPENBOT_AGENT_TEMPLATE_PATH_PREFIX}${id}`;
}

function assertAgentTemplateId(id: string): void {
  if (!isAgentTemplateId(id)) throw new Error("The agent link is invalid.");
}
