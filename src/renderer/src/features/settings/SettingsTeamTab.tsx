import {
  type MarketplaceSkillDetail,
  UNIVERSAL_MEMORY_LIMIT,
  UNIVERSAL_MEMORY_TEXT_LIMIT,
  UNIVERSAL_SKILL_LIMIT,
  type UniversalMemoriesSnapshot,
  type UniversalMemory,
  type UniversalMemoryChange,
  type UniversalSkillsSnapshot,
} from "@openbot/contracts/ipc";
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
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
} from "@openbot/ui";
import { createSignal, For, onSettled, Show } from "solid-js";
import { useI18n } from "../../i18n-context";
import { settingsPort } from "./settings-port";

export function SettingsTeamTab() {
  const i18n = useI18n();
  const [memories, setMemories] = createSignal<UniversalMemoriesSnapshot>({ memories: [] });
  const [skills, setSkills] = createSignal<UniversalSkillsSnapshot>({ skillIds: [] });
  const [library, setLibrary] = createSignal<readonly MarketplaceSkillDetail[]>([]);
  const [draft, setDraft] = createSignal("");
  const [editing, setEditing] = createSignal<{ id: string; text: string } | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  onSettled(() => {
    let active = true;
    const port = settingsPort();
    void port.getUniversalMemories().then((loaded) => {
      if (active) setMemories(loaded);
    });
    void port.getUniversalSkills().then((loaded) => {
      if (active) setSkills(loaded);
    });
    void port.skills
      .localList()
      .then((listed) => {
        if (active) setLibrary(listed);
      })
      .catch(() => undefined);
    const stopMemories = port.onUniversalMemories(setMemories);
    const stopSkills = port.onUniversalSkills(setSkills);
    return () => {
      active = false;
      stopMemories();
      stopSkills();
    };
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
      <SettingsSection title={i18n.t("settings.team.memories.title")}>
        <ItemGroup class="settings-modal-card">
          <Item data-settings-row="settings.team.memories.title" class="settings-modal-row">
            <ItemContent>
              <ItemTitle>{i18n.t("settings.team.memories.title")}</ItemTitle>
              <ItemDescription>
                {i18n.t("settings.team.memories.description", {
                  count: memories().memories.length,
                  limit: UNIVERSAL_MEMORY_LIMIT,
                })}
              </ItemDescription>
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
      <SettingsSection title={i18n.t("settings.team.skills.title")}>
        <ItemGroup class="settings-modal-card">
          <Item data-settings-row="settings.team.skills.title" class="settings-modal-row">
            <ItemContent>
              <ItemDescription>
                {i18n.t("settings.team.skills.description", {
                  count: skills().skillIds.length,
                  limit: UNIVERSAL_SKILL_LIMIT,
                })}
              </ItemDescription>
            </ItemContent>
          </Item>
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
