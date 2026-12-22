import type { Mission } from "@marion/contracts/ipc";
import { ConfirmDialog } from "@marion/ui";
import { Button } from "@marion/ui/button";
import { SettingsBackIcon, SettingsForwardIcon } from "@marion/ui/components/SettingsPanel";
import type { MissionDraft } from "@marion/ui/features/missions/MissionEditor";
import { type MissionEditTarget, MissionPanel } from "@marion/ui/features/missions/MissionPanel";
import { useText } from "@marion/ui/text";
import { createSignal, onCleanup, untrack } from "solid-js";
import type { RegisterLeaveGuard } from "../conversation/detail-leave-guard";
import type { MissionsStore } from "./missions-store";

export interface AgentMissionsViewProps {
  store: MissionsStore;
  onBack: () => void;
  onClose?: (() => void) | undefined;
  registerLeaveGuard?: RegisterLeaveGuard | undefined;
}

export function AgentMissionsView(props: AgentMissionsViewProps) {
  const { t } = useText();
  const [editing, setEditing] = createSignal<MissionEditTarget | null>(null);
  const edit = (target: MissionEditTarget | null) => {
    props.store.clearError();
    setEditing(target);
  };
  const [dirty, setDirty] = createSignal(false);
  const [pendingLeave, setPendingLeave] = createSignal<(() => void) | null>(null);
  let saving = false;
  let leaveAfterSave: (() => void) | null = null;

  function requestLeave(leave: () => void): void {
    if (!editing() || !dirty()) leave();
    else if (saving) leaveAfterSave = leave;
    else setPendingLeave(() => leave);
  }
  const releaseLeaveGuard = untrack(() => props.registerLeaveGuard?.(requestLeave));
  onCleanup(() => {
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
    saving = true;
    const saved = await props.store.save(mission, draft, start);
    saving = false;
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
            onDirtyChange={setDirty}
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
