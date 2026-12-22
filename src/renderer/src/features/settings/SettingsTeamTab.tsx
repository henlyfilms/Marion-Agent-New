import {
  type ClientAgentSummary,
  type MarketplaceSkillDetail,
  UNIVERSAL_MEMORY_LIMIT,
  UNIVERSAL_MEMORY_TEXT_LIMIT,
  UNIVERSAL_SKILL_LIMIT,
  type UniversalMemoriesSnapshot,
  type UniversalMemory,
  type UniversalMemoryChange,
  type UniversalSkillsSnapshot,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  Lock,
  LockOpen,
  Pencil,
  SettingsSection,
  Switch,
  Textarea,
  Trash2,
  TriangleAlert,
} from "@marion/ui";
import { createMemo, createSignal, For, Show } from "solid-js";
import { useI18n } from "../../i18n-context";
import { useFullAccess } from "./full-access";
import { SettingsLoadError } from "./SettingsLoadError";
import { settingsPort } from "./settings-port";
import { whileSettingsTabActive } from "./settings-tab-activity";
import { loadWhileSettingsTabActive } from "./settings-tab-load";
import {
  detectTeamConflicts,
  type TeamConflict,
  type TeamConflictRule,
  universalMemoryTokens,
  universalSkillFootprint,
} from "./team-skill-conflicts";

const CONFLICT_TEXT = {
  forcesDelegation: "settings.team.conflict.forcesDelegation",
  forcesDirectEdits: "settings.team.conflict.forcesDirectEdits",
  permissionMode: "settings.team.conflict.permissionMode",
  skipsApprovals: "settings.team.conflict.skipsApprovals",
  switchesProvider: "settings.team.conflict.switchesProvider",
  holdsProvider: "settings.team.conflict.holdsProvider",
  rotatesChat: "settings.team.conflict.rotatesChat",
  limitsVerification: "settings.team.conflict.limitsVerification",
  fixedModel: "settings.team.conflict.fixedModel",
} as const satisfies Record<TeamConflictRule, AppTextKey>;

export function SettingsTeamTab() {
  const i18n = useI18n();
  const [memories, setMemories] = createSignal<UniversalMemoriesSnapshot>({ memories: [] });
  const [skills, setSkills] = createSignal<UniversalSkillsSnapshot>({ skillIds: [] });
  const [library, setLibrary] = createSignal<readonly MarketplaceSkillDetail[]>([]);
  const [draft, setDraft] = createSignal("");
  const [editing, setEditing] = createSignal<{ id: string; text: string } | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [bots, setBots] = createSignal<readonly ClientAgentSummary[]>([]);
  const [botsFailed, setBotsFailed] = createSignal(false);
  const fullAccess = useFullAccess();

  const universalLibrary = createMemo(() => library().filter((skill) => skills().skillIds.includes(skill.id)));
  const conflicts = createMemo(() =>
    detectTeamConflicts({
      items: [
        ...memories().memories.map((memory) => ({
          id: memory.id,
          kind: "memory" as const,
          name: memory.text,
          text: memory.text,
        })),
        ...universalLibrary().map((skill) => ({
          id: skill.id,
          kind: "skill" as const,
          name: skill.name,
          text: `${skill.description}\n${skill.instructions}`,
        })),
      ],
      bots: bots(),
      fullAccess: fullAccess.enabled(),
    }),
  );

  function conflictBots(conflict: TeamConflict): string {
    if (conflict.agentIds.length === bots().length) return i18n.t("settings.team.conflicts.allBots");
    const names = bots()
      .filter((bot) => conflict.agentIds.includes(bot.id))
      .map((bot) => bot.name);
    return i18n.t("settings.team.conflicts.bots", { names: names.join(", ") });
  }

  whileSettingsTabActive(() => {
    let active = true;
    const port = settingsPort();
    void port.skills
      .localList()
      .then((listed) => {
        if (active) setLibrary(listed);
      })
      .catch(() => undefined);
    void port.agent
      .listAgents()
      .then((listed) => {
        if (!active) return;
        setBots(listed);
        setBotsFailed(false);
      })
      .catch(() => {
        if (active) setBotsFailed(true);
      });
    return () => {
      active = false;
    };
  });
  const savedMemories = loadWhileSettingsTabActive({
    read: () => settingsPort().getUniversalMemories(),
    show: setMemories,
    follow: () => settingsPort().onUniversalMemories(setMemories),
    failed: () => i18n.t("settings.team.memories.loadFailed"),
  });
  const savedSkills = loadWhileSettingsTabActive({
    read: () => settingsPort().getUniversalSkills(),
    show: setSkills,
    follow: () => settingsPort().onUniversalSkills(setSkills),
    failed: () => i18n.t("settings.team.skills.loadFailed"),
  });

  async function change(next: UniversalMemoryChange): Promise<boolean> {
    try {
      setMemories(await settingsPort().changeUniversalMemories(next));
      setError(null);
      return true;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : i18n.t("settings.team.saveFailed"));
      return false;
    }
  }

  async function add(): Promise<void> {
    const text = draft().trim();
    if (!text) return;
    if (await change({ action: "add", text })) setDraft("");
  }

  async function saveEdit(): Promise<void> {
    const current = editing();
    if (!current) return;
    if (await change({ action: "update", id: current.id, text: current.text })) setEditing(null);
  }

  async function setUniversal(skillId: string, universal: boolean): Promise<void> {
    try {
      setSkills(await settingsPort().setUniversalSkill({ skillId, universal }));
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : i18n.t("settings.team.saveFailed"));
    }
  }

  const memoryRow = (memory: UniversalMemory) => (
    <Item class="settings-modal-row">
      <ItemContent>
        <Show
          when={editing()?.id === memory.id}
          fallback={
            <>
              <ItemTitle>{memory.text}</ItemTitle>
              <ItemDescription>
                {memory.source === "agent"
                  ? i18n.t("settings.team.memory.byAgent")
                  : i18n.t("settings.team.memory.byOwner")}
                {memory.locked ? ` · ${i18n.t("settings.team.memory.locked")}` : ""}
                {` · ${i18n.t("settings.team.tokens.memory", { count: universalMemoryTokens(memory.text) })}`}
              </ItemDescription>
            </>
          }
        >
          <Textarea
            aria-label={i18n.t("settings.team.memory.edit")}
            maxlength={UNIVERSAL_MEMORY_TEXT_LIMIT}
            value={editing()?.text ?? ""}
            onValueChange={(text) => setEditing({ id: memory.id, text })}
          />
        </Show>
      </ItemContent>
      <ItemActions>
        <Show
          when={editing()?.id === memory.id}
          fallback={
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label={i18n.t("settings.team.memory.edit")}
                onClick={() => setEditing({ id: memory.id, text: memory.text })}
              >
                <Pencil aria-hidden="true" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label={memory.locked ? i18n.t("settings.team.memory.unlock") : i18n.t("settings.team.memory.lock")}
                aria-pressed={memory.locked ? "true" : "false"}
                onClick={() => void change({ action: "update", id: memory.id, locked: !memory.locked })}
              >
                <Show when={memory.locked} fallback={<LockOpen aria-hidden="true" />}>
                  <Lock aria-hidden="true" />
                </Show>
              </Button>
              <Button
                variant="destructive-ghost"
                size="icon"
                aria-label={i18n.t("settings.team.memory.delete")}
                onClick={() => void change({ action: "delete", id: memory.id })}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </>
          }
        >
          <Button variant="outline" size="sm" onClick={() => setEditing(null)}>
            {i18n.t("settings.team.memory.cancel")}
          </Button>
          <Button size="sm" onClick={() => void saveEdit()}>
            {i18n.t("settings.team.memory.save")}
          </Button>
        </Show>
      </ItemActions>
    </Item>
  );

  return (
    <>
      <SettingsSection
        title={i18n.t("settings.team.memories.title")}
        description={i18n.t("settings.team.memories.description", {
          count: memories().memories.length,
          limit: UNIVERSAL_MEMORY_LIMIT,
        })}
      >
        <Show when={savedMemories.error()}>
          {(message) => <SettingsLoadError message={message()} onRetry={savedMemories.retry} />}
        </Show>
        <ItemGroup class="settings-modal-card">
          <Item data-settings-row="settings.team.memories.title" class="settings-modal-row">
            <ItemContent>
              <ItemTitle>{i18n.t("settings.team.memory.new")}</ItemTitle>
              <Textarea
                aria-label={i18n.t("settings.team.memory.new")}
                placeholder={i18n.t("settings.team.memory.placeholder")}
                maxlength={UNIVERSAL_MEMORY_TEXT_LIMIT}
                value={draft()}
                onValueChange={setDraft}
              />
            </ItemContent>
            <ItemActions>
              <Button
                size="sm"
                disabled={!draft().trim() || memories().memories.length >= UNIVERSAL_MEMORY_LIMIT}
                onClick={() => void add()}
              >
                {i18n.t("settings.team.memory.add")}
              </Button>
            </ItemActions>
          </Item>
          <For each={memories().memories}>{(memory) => memoryRow(memory)}</For>
        </ItemGroup>
      </SettingsSection>
      <SettingsSection
        data-settings-row="settings.team.skills.title"
        title={i18n.t("settings.team.skills.title")}
        description={i18n.t("settings.team.skills.description", {
          count: skills().skillIds.length,
          limit: UNIVERSAL_SKILL_LIMIT,
        })}
      >
        <Show when={savedSkills.error()}>
          {(message) => <SettingsLoadError message={message()} onRetry={savedSkills.retry} />}
        </Show>
        <ItemGroup class="settings-modal-card">
          <Show when={library().length === 0}>
            <Item class="settings-modal-row">
              <ItemContent>
                <ItemDescription>{i18n.t("settings.team.skills.empty")}</ItemDescription>
              </ItemContent>
            </Item>
          </Show>
          <For each={library()}>
            {(skill) => (
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemTitle>{skill.name}</ItemTitle>
                  <ItemDescription>{skill.description}</ItemDescription>
                  <ItemDescription>
                    {i18n.t("settings.team.tokens.skill", universalSkillFootprint(skill))}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch
                    size="sm"
                    aria-label={i18n.t("settings.team.skills.toggle", { name: skill.name })}
                    checked={skills().skillIds.includes(skill.id)}
                    onChange={(next) => void setUniversal(skill.id, next)}
                  />
                </ItemActions>
              </Item>
            )}
          </For>
        </ItemGroup>
      </SettingsSection>
      <Show when={conflicts().length > 0 || botsFailed()}>
        <SettingsSection title={i18n.t("settings.team.conflicts.title")}>
          <ItemGroup class="settings-modal-card">
            <Item data-settings-row="settings.team.conflicts.title" class="settings-modal-row">
              <ItemContent>
                <ItemDescription>
                  {botsFailed()
                    ? i18n.t("settings.team.conflicts.loadFailed")
                    : i18n.t("settings.team.conflicts.description")}
                </ItemDescription>
              </ItemContent>
            </Item>
            <For each={conflicts()}>
              {(conflict) => (
                <Alert tone="warning" role="status">
                  <AlertIcon>
                    <TriangleAlert aria-hidden="true" />
                  </AlertIcon>
                  <AlertContent>
                    <AlertTitle>{conflict.itemName}</AlertTitle>
                    <AlertDescription>{i18n.t(CONFLICT_TEXT[conflict.rule])}</AlertDescription>
                    <For each={conflict.sentences}>
                      {(sentence) => (
                        <AlertDescription>
                          <q>{sentence}</q>
                        </AlertDescription>
                      )}
                    </For>
                    <AlertDescription>{conflictBots(conflict)}</AlertDescription>
                  </AlertContent>
                </Alert>
              )}
            </For>
          </ItemGroup>
        </SettingsSection>
      </Show>
      <Show when={error()}>
        {(message) => (
          <Alert tone="danger" role="alert">
            <AlertIcon>
              <TriangleAlert aria-hidden="true" />
            </AlertIcon>
            <AlertContent>
              <AlertDescription>{message()}</AlertDescription>
            </AlertContent>
          </Alert>
        )}
      </Show>
    </>
  );
}
