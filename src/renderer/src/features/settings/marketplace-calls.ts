import type { McpAccessSnapshot, SetMcpAccessInput } from "@marion/contracts/ipc";
import type { PluginCatalog } from "@marion/contracts/plugin-catalog";
import { appPort } from "../../app-port";
import { type AgentSkillCalls, agentSkillCalls, type SkillsPort, skillsPort } from "../../skills-port";

export interface MarketplaceCalls {
  skills: Pick<SkillsPort["skills"], "get">;
  pluginCatalog: () => Promise<PluginCatalog | null>;
  agentSkills: (hostServerId?: string) => AgentSkillCalls;
  mcp: Pick<
    SkillsPort["agent"],
    | "cancelMcpSignIn"
    | "listMcpServers"
    | "listMcpSignIns"
    | "mcpSignInApp"
    | "removeMcpServer"
    | "removeMcpSignInApp"
    | "saveMcpServer"
    | "saveMcpSignInApp"
    | "setMcpServerEnabled"
    | "signInMcpServer"
    | "signOutMcpServer"
    | "testMcpServer"
  >;
  mcpAccess?: MarketplaceMcpAccessCalls | undefined;
  openUrl: (url: string) => Promise<void>;
  pasteSignInAddress?: ((url: string, address: string, serverId: string) => Promise<void>) | undefined;
  copySignInLink?: ((url: string, serverId: string) => Promise<void>) | undefined;
  macAutomation?: SkillsPort["macAutomation"]["request"] | undefined;
}

interface MarketplaceMcpAccessCalls {
  get: (serverId: string) => Promise<McpAccessSnapshot>;
  set: (input: SetMcpAccessInput, serverId: string) => Promise<McpAccessSnapshot>;
  roles: (serverId: string) => Promise<readonly { id: string; name: string }[]>;
}

export function desktopMarketplaceCalls(): MarketplaceCalls {
  const port = skillsPort();
  return {
    skills: port.skills,
    pluginCatalog: () => port.skills.pluginCatalog(),
    agentSkills: agentSkillCalls,
    mcp: port.agent,
    mcpAccess: {
      get: (serverId) => port.agent.getMcpAccess(serverId),
      set: (input, serverId) => port.agent.setMcpAccess(input, serverId),
      roles: async () => [],
    },
    openUrl: (url) => appPort().openUrl(url),
    pasteSignInAddress: (url, address, serverId) => port.agent.completeMcpSignInRelay({ url, address }, serverId),
    copySignInLink: (url, serverId) => port.agent.copyMcpSignInLink({ url }, serverId),
    macAutomation: (targets) => port.macAutomation.request(targets),
  };
}
