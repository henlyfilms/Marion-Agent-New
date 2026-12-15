import { Button } from "@marion/ui/button";
import { SettingsBackIcon, SettingsForwardIcon } from "@marion/ui/components/SettingsPanel";
import { type MissionEditTarget, MissionPanel } from "@marion/ui/features/missions/MissionPanel";
import { useText } from "@marion/ui/text";
import { createSignal } from "solid-js";
import type { MissionsStore } from "./missions-store";

export interface AgentMissionsViewProps {
  store: MissionsStore;
  onBack: () => void;
  onClose?: (() => void) | undefined;
}

export function AgentMissionsView(props: AgentMissionsViewProps) {
  const { t } = useText();
  const [editing, setEditing] = createSignal<MissionEditTarget | null>(null);
  const edit = (target: MissionEditTarget | null) => {
    props.store.clearError();
    setEditing(target);
  };
  return (
    <div class="agent-routines-overlay">
      <div class="agent-routines-settings agent-missions-settings">
        <header class="settings-panel-header agent-routines-header">
          <Button
            variant="ghost"
            type="button"
            class="settings-panel-nav-button"
            aria-label={t("mission.back")}
            onClick={() => (editing() ? edit(null) : props.onBack())}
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
            onClick={() => props.onClose?.()}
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
            onSave={(mission, draft, start) => {
              void props.store.save(mission, draft, start).then((saved) => {
                if (saved) setEditing(null);
              });
            }}
            onAction={(mission, action) => void props.store.act(mission, action)}
            onAnswer={(mission, answer) => void props.store.answer(mission, answer)}
            onDelete={(mission) => void props.store.remove(mission)}
          />
        </div>
      </div>
    </div>
  );
}
