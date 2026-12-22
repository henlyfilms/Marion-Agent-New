import type { Mission } from "@marion/contracts/ipc";
import { ConfirmDialog } from "@marion/ui";
import { Button } from "@marion/ui/button";
import { SettingsBackIcon, SettingsForwardIcon } from "@marion/ui/components/SettingsPanel";
import type { MissionDraft, MissionEditorDraft } from "@marion/ui/features/missions/MissionEditor";
import { type MissionEditTarget, MissionPanel } from "@marion/ui/features/missions/MissionPanel";
import { useText } from "@marion/ui/text";
import { createSignal, onCleanup, untrack } from "solid-js";
import type { RegisterLeaveGuard } from "../conversation/detail-leave-guard";
import { createEditorDrafts } from "../conversation/editor-drafts";
import type { MissionsStore } from "./missions-store";

export interface AgentMissionsViewProps {
  store: MissionsStore;
  serverId: string;
  agentId: string;
  onBack: () => void;
  onClose?: (() => void) | undefined;
  registerLeaveGuard?: RegisterLeaveGuard | undefined;
}

interface KeptMissionDraft {
  mission: Mission | null;
  draft: MissionEditorDraft;
}

export const missionDrafts = createEditorDrafts<KeptMissionDraft>();

function editedFields(mission: Mission): string {
  return JSON.stringify([
    mission.objective,
    mission.criteria.map(({ id, text }) => [id, text]),
    mission.deadline,
    mission.budget.kind,
    mission.budget.limit,
  ]);
}

export function AgentMissionsView(props: AgentMissionsViewProps) {
  const { t } = useText();
  const slot = untrack(() => missionDrafts.slot(props.serverId, props.agentId));
  const restored = slot.read();
  const [editing, setEditing] = createSignal<MissionEditTarget | null>(
    restored && { mission: restored.mission, kept: restored.draft },
  );
  const edit = (target: MissionEditTarget | null) => {
    slot.clear();
    props.store.clearError();
    setEditing(target);
  };
  const [dirty, setDirty] = createSignal(false);
  const [pendingLeave, setPendingLeave] = createSignal<(() => void) | null>(null);
  let saving = false;
  let closed = false;
  let latest: MissionEditorDraft | null = null;
  let leaveAfterSave: (() => void) | null = null;

  const listed = () => {
    const mission = editing()?.mission;
    return mission ? props.store.missions().find((item) => item.id === mission.id) : undefined;
  };
  const deleted = () => Boolean(editing()?.mission) && props.store.loaded() && !listed();
  const notice = () => {
    const target = editing();
    if (!target || props.store.busyId() !== null) return null;
    if (deleted()) return t("mission.editor.deletedElsewhere");
    const current = listed();
    if (target.mission && current && editedFields(current) !== editedFields(target.mission))
      return t("mission.editor.changedElsewhere");
    return target.kept ? t("mission.editor.notSavedYet") : null;
  };

  function keep(draft: MissionEditorDraft | null): void {
    latest = draft;
    if (saving) return;
    if (draft) slot.write({ mission: untrack(editing)?.mission ?? null, draft });
    else slot.clear();
  }

  function requestLeave(leave: () => void): void {
    if (!editing() || !dirty()) leave();
    else if (saving) leaveAfterSave = leave;
    else setPendingLeave(() => leave);
  }
  const releaseLeaveGuard = untrack(() => props.registerLeaveGuard?.(requestLeave));
  onCleanup(() => {
    closed = true;
    leaveAfterSave = null;
    releaseLeaveGuard?.();
  });

  function discard(): void {
    const leave = pendingLeave();
    setPendingLeave(null);
    edit(null);
    leave?.();
  }

  async function save(mission: Mission | null, draft: MissionDraft, start: boolean): Promise<void> {
    const target = deleted() ? null : mission;
    saving = true;
    slot.clear();
    const saved = await props.store.save(target, draft, start);
    saving = false;
    if (!saved && latest && !(closed && slot.read())) slot.write({ mission, draft: latest });
    if (closed) return;
    const leave = leaveAfterSave;
    leaveAfterSave = null;
    if (saved) {
      setEditing(null);
      leave?.();
    } else if (leave) setPendingLeave(() => leave);
  }
  return (
    <div class="agent-routines-overlay">
      <div class="agent-routines-settings agent-missions-settings">
        <header class="settings-panel-header agent-routines-header">
          <Button
            variant="ghost"
            type="button"
            class="settings-panel-nav-button"
            aria-label={t("mission.back")}
            onClick={() => (editing() ? requestLeave(() => edit(null)) : props.onBack())}
          >
            <SettingsBackIcon />
          </Button>
          <div class="agent-routines-heading">
            <h2>{t("mission.title")}</h2>
          </div>
          <Button
            variant="ghost"
            type="button"
            class="settings-panel-nav-button"
            aria-label={t("mission.close")}
            onClick={() => requestLeave(() => props.onClose?.())}
          >
            <SettingsForwardIcon />
          </Button>
        </header>
        <div class="agent-routines-body">
          <MissionPanel
            missions={props.store.missions()}
            loading={props.store.loading()}
            now={props.store.now()}
            busyId={props.store.busyId()}
            error={props.store.error()}
            editing={editing()}
            onEdit={edit}
            editorNotice={notice()}
            onDirtyChange={setDirty}
            onDraftChange={keep}
            onSave={(mission, draft, start) => void save(mission, draft, start)}
            onAction={(mission, action) => void props.store.act(mission, action)}
            onAnswer={(mission, answer) => props.store.answer(mission, answer)}
            onDelete={(mission) => void props.store.remove(mission)}
          />
        </div>
      </div>
      <ConfirmDialog
        open={pendingLeave() !== null}
        onCancel={() => setPendingLeave(null)}
        onConfirm={discard}
        title={t("routine.settings.discardTitle")}
        description={t("mission.editor.discardDescription")}
        confirmLabel={t("routine.settings.discardConfirm")}
        cancelLabel={t("routine.settings.keepEditing")}
        initialFocus="cancel"
      />
    </div>
  );
}
