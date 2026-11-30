import {
  type GithubSkillSource,
  type InstalledSkill,
  type InstallSkillInput,
  LOCAL_SERVER_ID,
  type MarionDesktopApi,
  type SetEnabledSkillInput,
  type UninstallSkillInput,
} from "@marion/contracts/ipc";

export interface SkillsPort extends Pick<MarionDesktopApi, "getUniversalSkills" | "onUniversalSkills"> {
  agent: Pick<
    MarionDesktopApi["agent"],
    | "cancelMcpSignIn"
    | "completeMcpSignInRelay"
    | "copyMcpSignInLink"
    | "getMcpAccess"
    | "installAgentSkill"
    | "listAgentSkills"
    | "listInstalledSkills"
    | "listMcpServers"
    | "listMcpSignIns"
    | "mcpSignInApp"
    | "onEvent"
    | "readGithubSkills"
    | "removeMcpServer"
    | "removeMcpSignInApp"
    | "saveMcpServer"
    | "saveMcpSignInApp"
    | "setAgentSkillEnabled"
    | "setMcpAccess"
    | "setMcpServerEnabled"
    | "signInMcpServer"
    | "signOutMcpServer"
    | "testMcpServer"
    | "uninstallAgentSkill"
  >;
  macAutomation: Pick<MarionDesktopApi["macAutomation"], "request">;
  skills: Pick<
    MarionDesktopApi["skills"],
    | "get"
    | "install"
    | "listInstalled"
    | "localGet"
    | "localInstall"
    | "localList"
    | "pluginCatalog"
    | "setEnabled"
    | "uninstall"
  >;
}

export function skillsPort(): SkillsPort {
  return window.marion;
}

export type SkillCatalogCalls = Pick<SkillsPort["skills"], "get">;

export interface AgentSkillCalls {
  listInstalled(agentId: string): Promise<InstalledSkill[]>;
  install(input: InstallSkillInput): Promise<InstalledSkill>;
  uninstall(input: UninstallSkillInput): Promise<void>;
  setEnabled(input: SetEnabledSkillInput): Promise<InstalledSkill>;
  readGithub?(link: string): Promise<GithubSkillSource>;
  onChanged?(listener: (agentId: string) => void): () => void;
}

export function agentSkillCalls(hostServerId?: string): AgentSkillCalls {
  const port = skillsPort();
  const onChanged = (listener: (agentId: string) => void) =>
    port.agent.onEvent((event) => {
      if (event.type === "skills-changed") listener(event.agentId);
    });
  if (!hostServerId)
    return {
      listInstalled: (agentId) => port.skills.listInstalled(agentId),
      install: (input) => port.skills.install(input),
      uninstall: (input) => port.skills.uninstall(input),
      setEnabled: (input) => port.skills.setEnabled(input),
      readGithub: (link) => port.agent.readGithubSkills(link, LOCAL_SERVER_ID),
      onChanged,
    };
  return {
    listInstalled: (agentId) => port.agent.listAgentSkills(agentId, hostServerId),
    install: (input) => port.agent.installAgentSkill(input, hostServerId),
    uninstall: (input) => port.agent.uninstallAgentSkill(input, hostServerId),
    setEnabled: (input) => port.agent.setAgentSkillEnabled(input, hostServerId),
    readGithub: (link) => port.agent.readGithubSkills(link, hostServerId),
    onChanged,
  };
}
