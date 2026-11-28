import {
  type AddedAgent,
  decodeBrowserComputerSharing,
  parseBrowserProfileId,
  parseBrowserProfileName,
  parseClearBrowserDataInput,
  parseDeleteBrowserProxyInput,
  parseSaveBrowserProxyInput,
  parseSetAgentDefaultChoiceInput,
  parseSetBrowserProfileProxyInput,
  parseUpdateAgentAdminSettingsInput,
  parseUpdateAgentBackupModelsInput,
  parseUpdateAgentBrowserProfileInput,
  parseUpdateAgentBuiltinMemoryInput,
  parseUpdateAgentDefaultsInput,
  parseUpdateAgentFastModeInput,
  parseUpdateAgentHostSettingsInput,
  parseUpdateAgentNewChatInput,
  parseUpdateAgentPlanCardInput,
  parseUpdateBrowserProfileInput,
} from "@openbot/contracts/ipc";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { AgentAdminSettingsService } from "../agent-admin-settings";
import type { AgentDefaultsSettingsService } from "../agent-defaults-settings";
import type { AgentHostSettingsService } from "../agent-host-settings";
import type { AgentMarketplaceService } from "../agent-marketplace-service";
import type { AgentTemplateService } from "../agent-template-service";
import type { BrowserProfileService } from "../browser-profile-service";
import type { SkillMarketplaceService } from "../skill-marketplace-service";
import { parseInstallAgentTemplate, parsePublishAgentTemplate } from "./agent-template-handlers";
import {
  parseInstallMarketplaceAgent,
  parseInstallSkill,
  parseSetEnabledSkill,
  parseUninstallSkill,
} from "./app-inputs";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";
import { requireString } from "./validation";

interface AgentAdminIpcDependencies {
  settings: AgentAdminSettingsService;
  hostSettings: AgentHostSettingsService;
  defaultsSettings: AgentDefaultsSettingsService;
  browserProfiles: BrowserProfileService;
  skills: Pick<SkillMarketplaceService, "listInstalled" | "install" | "uninstall" | "setEnabled" | "readGithub">;
  marketplaceAgents: Pick<AgentMarketplaceService, "install">;
  agentTemplates: Pick<AgentTemplateService, "install" | "preview" | "publish" | "unpublish">;
}

export function agentAdminIpcHandlers({
  settings,
  hostSettings,
  defaultsSettings,
  browserProfiles,
  skills,
  marketplaceAgents,
  agentTemplates,
}: AgentAdminIpcDependencies): Pick<IpcGroupHandlers, "agentAdmin"> {
  return {
    agentAdmin: {
      getAgentHostSettings: scopedHandler(
        (value) => requireString(value, "agentId"),
        (agentId) => hostSettings.read(agentId),
      ),
      updateAgentHostSettings: scopedHandler(parseUpdateAgentHostSettingsInput, (input) =>
        runCauseEffect(hostSettings.update(input)),
      ),
      getAgentBackupModels: scopedHandler(
        (value) => requireString(value, "agentId"),
        (agentId) => hostSettings.readBackupModels(agentId),
      ),
      updateAgentBackupModels: scopedHandler(parseUpdateAgentBackupModelsInput, (input) =>
        runCauseEffect(hostSettings.updateBackupModels(input)),
      ),
      getAgentNewChat: scopedHandler(
        (value) => requireString(value, "agentId"),
        (agentId) => hostSettings.readNewChat(agentId),
      ),
      updateAgentNewChat: scopedHandler(parseUpdateAgentNewChatInput, (input) =>
        runCauseEffect(hostSettings.updateNewChat(input)),
      ),
      getAgentPlanCard: scopedHandler(
        (value) => requireString(value, "agentId"),
        (agentId) => hostSettings.readPlanCard(agentId),
      ),
      updateAgentPlanCard: scopedHandler(parseUpdateAgentPlanCardInput, (input) =>
        runCauseEffect(hostSettings.updatePlanCard(input)),
      ),
      getAgentBuiltinMemory: scopedHandler(
        (value) => requireString(value, "agentId"),
        (agentId) => hostSettings.readBuiltinMemory(agentId),
      ),
      updateAgentBuiltinMemory: scopedHandler(parseUpdateAgentBuiltinMemoryInput, (input) =>
        runCauseEffect(hostSettings.updateBuiltinMemory(input)),
      ),
      getAgentFastMode: scopedHandler(
        (value) => requireString(value, "agentId"),
        (agentId) => hostSettings.readFastMode(agentId),
      ),
      updateAgentFastMode: scopedHandler(parseUpdateAgentFastModeInput, (input) =>
        runCauseEffect(hostSettings.updateFastMode(input)),
      ),
      listBrowserProfiles: scopedQueryHandler(() => browserProfiles.list()),
      createBrowserProfile: scopedHandler(parseBrowserProfileName, (name) =>
        runCauseEffect(browserProfiles.create(name)),
      ),
      updateBrowserProfile: scopedHandler(parseUpdateBrowserProfileInput, (input) =>
        runCauseEffect(browserProfiles.update(input)),
      ),
      clearBrowserData: scopedHandler(parseClearBrowserDataInput, (input) =>
        runCauseEffect(browserProfiles.clear(input)),
      ),
      deleteBrowserProfile: scopedHandler(parseBrowserProfileId, (profileId) =>
        runCauseEffect(browserProfiles.delete(profileId)),
      ),
      getAgentBrowserProfile: scopedHandler(
        (value) => requireString(value, "agentId"),
        (agentId) => browserProfiles.readAgent(agentId),
      ),
      updateAgentBrowserProfile: scopedHandler(parseUpdateAgentBrowserProfileInput, (input) =>
        runCauseEffect(browserProfiles.updateAgent(input)),
      ),
      getAgentDefaultsOverview: scopedQueryHandler(() => defaultsSettings.read()),
      updateAgentDefaultsOverview: scopedHandler(parseUpdateAgentDefaultsInput, (input) =>
        runCauseEffect(defaultsSettings.update(input)),
      ),
      setAgentDefaultChoice: scopedHandler(parseSetAgentDefaultChoiceInput, (input) =>
        runCauseEffect(defaultsSettings.setChoice(input)),
      ),
      listBrowserProxies: scopedQueryHandler(() => browserProfiles.listProxies()),
      saveBrowserProxy: scopedHandler(parseSaveBrowserProxyInput, (input) =>
        runCauseEffect(browserProfiles.saveProxy(input)),
      ),
      deleteBrowserProxy: scopedHandler(parseDeleteBrowserProxyInput, (input) =>
        runCauseEffect(browserProfiles.deleteProxy(input)),
      ),
      setBrowserProfileProxy: scopedHandler(parseSetBrowserProfileProxyInput, (input) =>
        runCauseEffect(browserProfiles.setProfileProxy(input)),
      ),
      getBrowserComputerSharing: scopedQueryHandler(() => null),
      setBrowserComputerSharing: scopedHandler(decodeBrowserComputerSharing, () => {
        throw new Error(sourceText("error.team.agentSettingsUnsupported"));
      }),
      listBrowserTabProfiles: scopedQueryHandler(() => browserProfiles.tabProfiles()),
      getAgentAdminSettings: scopedHandler(
        (value) => requireString(value, "agentId"),
        (agentId) => settings.read(agentId),
      ),
      updateAgentAdminSettings: scopedHandler(parseUpdateAgentAdminSettingsInput, (input) =>
        runCauseEffect(settings.update(input)),
      ),
      listAgentSkills: scopedHandler(
        (value) => requireString(value, "agentId"),
        (agentId) => runCauseEffect(skills.listInstalled(agentId)),
      ),
      installAgentSkill: scopedHandler(parseInstallSkill, (input) => runCauseEffect(skills.install(input))),
      uninstallAgentSkill: scopedHandler(parseUninstallSkill, (input) => runCauseEffect(skills.uninstall(input))),
      setAgentSkillEnabled: scopedHandler(parseSetEnabledSkill, (input) => runCauseEffect(skills.setEnabled(input))),
      readGithubSkills: scopedHandler(
        (value) => requireString(value, "link", 2048),
        (link) => runCauseEffect(skills.readGithub(link)),
      ),
      addMarketplaceAgent: scopedHandler(parseInstallMarketplaceAgent, async (input) =>
        addedAgent(await runCauseEffect(marketplaceAgents.install(input))),
      ),
      addTemplateAgent: scopedHandler(parseInstallAgentTemplate, async (input) =>
        addedAgent(await runCauseEffect(agentTemplates.install(input))),
      ),
      previewAgentTemplate: scopedHandler(
        (value) => requireString(value, "agentId"),
        (agentId) => runCauseEffect(agentTemplates.preview(agentId)),
      ),
      publishAgentTemplate: scopedHandler(parsePublishAgentTemplate, (input) =>
        runCauseEffect(agentTemplates.publish(input)),
      ),
      unpublishAgentTemplate: scopedHandler(
        (value) => requireString(value, "agentId"),
        (agentId) => runCauseEffect(agentTemplates.unpublish(agentId)),
      ),
    },
  };
}

function addedAgent({ agent }: { agent: { id: string; name: string } }): AddedAgent {
  return { id: agent.id, name: agent.name };
}
