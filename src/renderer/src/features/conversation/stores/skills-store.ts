import type { InstalledSkill } from "@marion/contracts/ipc";
import { createEffect, createMemo, createSignal } from "solid-js";
import { createUniversalSkillIds } from "../../../universal-skills";
import { conversationRuntime } from "../conversation-runtime";
import type { ConversationProps } from "../conversation-types";
import { installedSkillsRequestKey } from "../installed-skills-source";

const SKILL_AGENT_ID_SEPARATOR = "\u0001";

export interface SkillsStoreDeps {
  props: ConversationProps;
  settingsOpen: () => boolean;
}

function skillAgentIds(props: ConversationProps): string[] {
  if (props.channel) return [...new Set((props.mentionAgents ?? []).map((agent) => agent.id))].sort();
  return props.agent?.id ? [props.agent.id] : [];
}

const usable = (skill: InstalledSkill) =>
  skill.state !== "needs-repair" && skill.enabled !== false && skill.problem === undefined;

function mergedSkills(lists: readonly InstalledSkill[][]): InstalledSkill[] {
  const skills = new Map<string, InstalledSkill>();
  for (const skill of lists.flat()) {
    const kept = skills.get(skill.skillId);
    if (!kept || (!usable(kept) && usable(skill))) skills.set(skill.skillId, skill);
  }
  return [...skills.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export type ListedSkill = InstalledSkill & { universal?: boolean };

function markUniversalSkills(skills: InstalledSkill[], universalIds: ReadonlySet<string>): ListedSkill[] {
  if (universalIds.size === 0) return skills;
  return skills.map((skill) => (universalIds.has(skill.skillId) ? { ...skill, universal: true } : skill));
}

export function createSkillsStore(deps: SkillsStoreDeps) {
  const [loadedSkills, setInstalledSkills] = createSignal<InstalledSkill[]>([]);
  const universalSkillIds = createUniversalSkillIds();
  const installedSkills = createMemo(() => markUniversalSkills(loadedSkills(), universalSkillIds()));
  const [installedSkillsLoadFailed, setInstalledSkillsLoadFailed] = createSignal(false);
  let installedSkillsRequest = 0;
  let installedSkillsSourceId: string | undefined;
  let skillsByAgent = new Map<string, InstalledSkill[]>();
  let skillsServerId: string | undefined;
  const showLoadedSkills = (agentIds: readonly string[]) =>
    setInstalledSkills(mergedSkills(agentIds.map((agentId) => skillsByAgent.get(agentId) ?? [])));
  const agentIdsKey = createMemo(() => skillAgentIds(deps.props).join(SKILL_AGENT_ID_SEPARATOR));
  const installedSkillsSource = createMemo(() =>
    installedSkillsRequestKey(agentIdsKey(), deps.props.server, deps.props.skillsMarketplaceOpen === true),
  );
  const refreshKey = createMemo(
    () => `${installedSkillsSource()}\0${deps.props.activeTurnId ?? ""}\0${deps.settingsOpen()}`,
  );
  createEffect(refreshKey, (source) => {
    const request = ++installedSkillsRequest;
    const [serverId = "", agentIdsText = "", , visibility] = source.split("\0");
    if (!agentIdsText) {
      installedSkillsSourceId = undefined;
      skillsByAgent = new Map();
      setInstalledSkills([]);
      setInstalledSkillsLoadFailed(false);
      return;
    }
    if (visibility === "hidden") return;
    const sourceId = `${serverId}\0${agentIdsText}`;
    const agentIds = agentIdsText.split(SKILL_AGENT_ID_SEPARATOR);
    if (installedSkillsSourceId !== sourceId) {
      installedSkillsSourceId = sourceId;
      const kept = skillsServerId === serverId ? skillsByAgent : new Map<string, InstalledSkill[]>();
      skillsByAgent = new Map(
        agentIds.flatMap((agentId) => {
          const skills = kept.get(agentId);
          return skills ? [[agentId, skills] as const] : [];
        }),
      );
      skillsServerId = serverId;
      showLoadedSkills(agentIds);
      setInstalledSkillsLoadFailed(false);
    }
    const runtime = conversationRuntime();
    void Promise.allSettled(agentIds.map((agentId) => runtime.agent.listInstalledSkills(agentId))).then((results) => {
      if (request !== installedSkillsRequest) return;
      results.forEach((result, index) => {
        if (result.status === "fulfilled") skillsByAgent.set(agentIds[index] ?? "", result.value);
      });
      showLoadedSkills(agentIds);
      setInstalledSkillsLoadFailed(results.some((result) => result.status === "rejected"));
    });
  });

  return {
    installedSkills,
    installedSkillsLoadFailed,
  };
}
