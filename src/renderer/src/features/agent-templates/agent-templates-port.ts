import type { MarionDesktopApi } from "@marion/contracts/ipc";

export interface AgentTemplatesPort {
  agent: Pick<
    MarionDesktopApi["agent"],
    "addTemplateAgent" | "previewAgentTemplate" | "publishAgentTemplate" | "unpublishAgentTemplate"
  >;
  agentTemplates: Pick<MarionDesktopApi["agentTemplates"], "get" | "install" | "preview" | "publish" | "unpublish">;
}

export interface AgentTemplateInstallCalls {
  agent: Pick<AgentTemplatesPort["agent"], "addTemplateAgent">;
  agentTemplates: Pick<AgentTemplatesPort["agentTemplates"], "get" | "install">;
}

export function agentTemplatesPort(): AgentTemplatesPort {
  return window.marion;
}
