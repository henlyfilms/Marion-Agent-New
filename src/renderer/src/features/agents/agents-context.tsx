import {
  type AgentNotificationLevelsSnapshot,
  type AgentStatus,
  type AvatarImageInput,
  agentNotificationLevelMap,
  type ClientAgentModelOption,
  type ClientAgentSummary,
  type HiddenAgent,
  type ServerNotificationLevel,
  type UpdateAgentInput,
} from "@marion/contracts/ipc";
import type { AgentProfile } from "@marion/ui/data";
import type { CreationPreference, DevelopmentCreation } from "@marion/ui/features/agents/agent-creation-model";
import { createFirstAgentDraft, type FirstAgentDraft } from "@marion/ui/features/agents/FirstAgentSetup";
import { createMemo, createSignal, untrack } from "solid-js";
import { FALLBACK_STATUS } from "../../app-defaults";
import { agentProfilesEqual, toAgentProfile } from "../../app-message-projection";
import { createStoredProfile, updateStored } from "../../app-stored-values";
import { usePlatform } from "../../platform";
import { createScopeGuard } from "../../scope-lifetime";
import { createSimpleContext } from "../../simple-context";
import { useUiErrors } from "../../ui-errors";
import type { AgentSettingsRequest } from "../conversation/conversation-types";
import { useServers } from "../servers/servers-context";
import { useWindowPage } from "../window/window-page-context";
import { AGENT_SELECTION_STORAGE_KEY, readAgentSelection, writeAgentSelection } from "./agent-selection";
import { agentsPort } from "./agents-port";

const Agents = createSimpleContext({
  name: "Agents",
  init: () => {
    const { activeServer, activeServerId } = useServers();
    const windowPage = useWindowPage();
    const { uiErrors, setUiErrors, appendUiError } = useUiErrors();

    const [agentList, setAgentList] = createSignal<AgentProfile[]>([]);
    const [agentListSettled, setAgentListSettled] = createSignal(false);
    const [duplicatingAgentIds, setDuplicatingAgentIds] = createSignal<Set<string>>(new Set());
    const [modelOptions, setModelOptions] = createSignal<ClientAgentModelOption[]>([]);
    const selectionServerId = untrack(activeServerId);
    const scopeIsCurrent = createScopeGuard();
    const chatWindowAgentId = usePlatform().chatWindow?.agentId;
    let savedAgentId = chatWindowAgentId ?? readAgentSelection(AGENT_SELECTION_STORAGE_KEY)[selectionServerId] ?? "";
    const [activeAgentId, updateActiveAgentId] = createSignal("");
    const [agentChatOpenRevision, setAgentChatOpenRevision] = createSignal(0);
    const [agentSetupOpen, setAgentSetupOpen] = createSignal(false);
    const [editedDraft, setAgentSetupDraft] = createSignal<FirstAgentDraft>();
    const agentSetupDraft = createMemo(() => editedDraft() ?? createFirstAgentDraft());
    const [agentSetupModelTouched, setAgentSetupModelTouched] = createSignal(false);
    const [agentSetupError, setAgentSetupError] = createSignal<string | null>(null);
    const [creatingAgent, setCreatingAgent] = createSignal(false);
    const [serverSetupChoice, setServerSetupChoice] = createSignal<CreationPreference | null>(null);
    const agentListConnecting = createMemo(() => !agentListSettled());
    const [settingsRequest, setSettingsRequest] = createSignal<AgentSettingsRequest | null>(null);
    const [providerStatus, setAgentStatus] = createSignal<AgentStatus>(FALLBACK_STATUS);
    const agentStatus = createMemo(() => providerStatus());
    const platform = usePlatform();
    const developmentCreation = createMemo((): DevelopmentCreation | null => {
      if (activeServer() === undefined || platform.appInfo()?.variant !== "dev") return null;
      const available = new Set(
        agentStatus()
          .providers?.filter((row) => row.state === "available")
          .map((row) => row.id),
      );
      return { providerAvailable: (provider) => available.has(provider) };
    });
    let openedAgentChatId: string | null = null;
    const hiddenAgentIds = new Set<string>();
    const [userHiddenAgents, setUserHiddenAgents] = createSignal<HiddenAgent[]>([]);
    const userHiddenAgentIds = createMemo(() => new Set(userHiddenAgents().map((agent) => agent.agentId)));
    const userHiddenAgentsWork = () => true;
    const noAgentIds: ReadonlySet<string> = new Set();
    const userPausedAgentIds = createMemo(() => (userHiddenAgentsWork() ? noAgentIds : userHiddenAgentIds()));

    let launchHiddenChecked = false;
    function applyUserHiddenAgents(agents: HiddenAgent[]): void {
      if (!scopeIsCurrent()) return;
      setUserHiddenAgents(agents);
      if (launchHiddenChecked || chatWindowAgentId) return;
      launchHiddenChecked = true;
      const current = untrack(activeAgentId);
      if (!current || openedAgentChatId === current) return;
      if (!agents.some((entry) => entry.agentId === current)) return;
      const hidden = new Set(agents.map((entry) => entry.agentId));
      const next = untrack(agentList).find((agent) => !hidden.has(agent.id));
      if (next) setActiveAgentId(next.id);
    }

    const [ownAgentLevels, setOwnAgentLevels] = createSignal<ReadonlyMap<string, ServerNotificationLevel>>(new Map());
    let ownAgentLevelsApplied = 0;
    const mutedAgentIds = createMemo(
      () => new Set([...ownAgentLevels()].flatMap(([agentId, level]) => (level === "nothing" ? [agentId] : []))),
    );

    function applyOwnAgentLevels(snapshot: Pick<AgentNotificationLevelsSnapshot, "agents">): void {
      if (!scopeIsCurrent()) return;
      ownAgentLevelsApplied += 1;
      setOwnAgentLevels(agentNotificationLevelMap({ server: null, agents: snapshot.agents }));
    }

    const activeAgent = createMemo(() => {
      const agentId = activeAgentId() || savedAgentId;
      return agentList().find((agent) => agent.id === agentId) ?? agentList()[0];
    });

    function setActiveAgentId(value: string | ((current: string) => string)): void {
      if (!scopeIsCurrent()) return;
      updateActiveAgentId((current) => {
        const next = typeof value === "function" ? value(current) : value;
        savedAgentId = "";
        if (!chatWindowAgentId) writeAgentSelection(AGENT_SELECTION_STORAGE_KEY, selectionServerId, next);
        return next;
      });
    }

    function explicitlyOpenedAgentChatId(): string | null {
      return openedAgentChatId;
    }

    function setExplicitlyOpenedAgentChatId(agentId: string | null): void {
      openedAgentChatId = agentId;
    }

    function applyStoredAgents(storedAgents: ClientAgentSummary[]): void {
      const currentById = new Map(agentList().map((agent) => [agent.id, agent]));
      const profiles = storedAgents.flatMap((stored) => {
        if (hiddenAgentIds.has(stored.id)) return [];
        const next = toAgentProfile(stored);
        const existing = currentById.get(next.id);
        if (!existing) return [createStoredProfile(next)];
        if (!agentProfilesEqual(existing, next)) updateStored(existing, next);
        return [existing];
      });
      setAgentList((current) =>
        current.length === profiles.length && current.every((agent, index) => agent === profiles[index])
          ? current
          : profiles,
      );
      setAgentListSettled(true);
      setActiveAgentId((current) => {
        const hidden = untrack(userHiddenAgentIds);
        const savedIsHidden = !current && !chatWindowAgentId && hidden.has(savedAgentId);
        const preferred = current || (savedIsHidden ? "" : savedAgentId);
        if (profiles.some((agent) => agent.id === preferred)) return preferred;
        return (profiles.find((agent) => !hidden.has(agent.id)) ?? profiles[0])?.id ?? "";
      });
      if (profiles.length === 0 && !agentSetupOpen()) {
        resetAgentSetupDraft();
        setAgentSetupError(null);
        setAgentSetupOpen(true);
      }
    }

    function hideAgent(agentId: string): (() => void) | null {
      const index = agentList().findIndex((agent) => agent.id === agentId);
      const agent = agentList()[index];
      if (!agent) return null;
      hiddenAgentIds.add(agentId);
      setAgentList((current) => current.filter((candidate) => candidate.id !== agentId));
      return () => {
        if (!hiddenAgentIds.delete(agentId)) return;
        setAgentList((current) =>
          current.some((candidate) => candidate.id === agentId)
            ? current
            : [...current.slice(0, index), agent, ...current.slice(index)],
        );
      };
    }

    function forgetHiddenAgent(agentId: string): void {
      hiddenAgentIds.delete(agentId);
    }

    function resetAgentSetupDraft(): void {
      setAgentSetupDraft(createFirstAgentDraft());
      setAgentSetupModelTouched(false);
    }

    function openAgentSetup(): void {
      windowPage.showAgents();
      windowPage.requestChat();
      if (agentSetupOpen()) return;
      resetAgentSetupDraft();
      setAgentSetupError(null);
      openedAgentChatId = null;
      setAgentSetupOpen(true);
    }

    function cancelAgentSetup(): void {
      if (creatingAgent() || agentList().length === 0) return;
      setAgentSetupOpen(false);
      setAgentSetupError(null);
      resetAgentSetupDraft();
    }

    async function updateAgent(agentId: string, updates: Omit<UpdateAgentInput, "agentId">): Promise<void> {
      const stored = await agentsPort().agent.updateAgent({
        agentId,
        ...updates,
      });
      const next = toAgentProfile(stored);
      setAgentList((current) => {
        const existingIndex = current.findIndex((agent) => agent.id === agentId);
        if (existingIndex === -1) return [...current, createStoredProfile(next)];
        const existing = current[existingIndex];
        if (existing) updateStored(existing, next);
        return [...current];
      });
    }

    async function setAgentAvatar(agentId: string, image: AvatarImageInput | null): Promise<void> {
      const stored = await agentsPort().agent.setAvatar({ agentId, image });
      const next = toAgentProfile(stored);
      setAgentList((current) => {
        const existing = current.find((agent) => agent.id === agentId);
        if (!existing) return [...current, createStoredProfile(next)];
        updateStored(existing, next);
        return current;
      });
    }

    return {
      agentList,
      setAgentList,
      agentListConnecting,
      agentListSettled,
      setAgentListSettled,
      duplicatingAgentIds,
      setDuplicatingAgentIds,
      modelOptions,
      setModelOptions,
      activeAgentId,
      setActiveAgentId,
      activeAgent,
      agentChatOpenRevision,
      setAgentChatOpenRevision,
      uiErrors,
      setUiErrors,
      appendUiError,
      agentSetupOpen,
      serverSetupChoice,
      setServerSetupChoice,
      setAgentSetupOpen,
      agentSetupDraft,
      setAgentSetupDraft,
      agentSetupModelTouched,
      setAgentSetupModelTouched,
      agentSetupError,
      setAgentSetupError,
      creatingAgent,
      setCreatingAgent,
      settingsRequest,
      setSettingsRequest,
      agentStatus,
      setAgentStatus,
      developmentCreation,
      explicitlyOpenedAgentChatId,
      setExplicitlyOpenedAgentChatId,
      applyStoredAgents,
      hideAgent,
      forgetHiddenAgent,
      userHiddenAgents,
      userHiddenAgentIds,
      userHiddenAgentsWork,
      userPausedAgentIds,
      applyUserHiddenAgents,
      ownAgentLevels,
      mutedAgentIds,
      applyOwnAgentLevels,
      ownAgentLevelsApplied: () => ownAgentLevelsApplied,
      openAgentSetup,
      cancelAgentSetup,
      updateAgent,
      setAgentAvatar,
    };
  },
});

export const AgentsProvider = Agents.provider;
export const useAgents = Agents.use;
