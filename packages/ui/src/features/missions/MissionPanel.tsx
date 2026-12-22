import type { Mission, MissionAction } from "@marion/contracts/ipc";
import { missionEnded } from "@marion/contracts/ipc";
import { createSignal, For, Show } from "solid-js";
import { Button } from "../../button";
import { Pencil, Plus, Trash2 } from "../../icons";
import { useText } from "../../text";
import { MissionCard } from "./MissionCard";
import { type MissionDraft, MissionEditor, type MissionEditorDraft } from "./MissionEditor";
import { missionActive } from "./mission-view";

export interface MissionEditTarget {
  mission: Mission | null;
  kept?: MissionEditorDraft | undefined;
}

export interface MissionPanelProps {
  missions: readonly Mission[];
  loading: boolean;
  now: number;
  busyId: string | null;
  error: string | null;
  editing: MissionEditTarget | null;
  onEdit: (target: MissionEditTarget | null) => void;
  editorNotice?: string | null | undefined;
  onDirtyChange?: ((dirty: boolean) => void) | undefined;
  onDraftChange?: ((draft: MissionEditorDraft | null) => void) | undefined;
  onSave: (mission: Mission | null, draft: MissionDraft, start: boolean) => void;
  onAction: (mission: Mission, action: MissionAction) => void;
  onAnswer: (mission: Mission, answer: string) => Promise<boolean>;
  onDelete: (mission: Mission) => void;
}

export function MissionPanel(props: MissionPanelProps) {
  const { t } = useText();
  const [errorFor, setErrorFor] = createSignal<string | null>(null);
  const ordered = () =>
    [...props.missions].sort((left, right) => {
      const rank = (mission: Mission) => (missionActive(mission) ? 0 : mission.state === "draft" ? 1 : 2);
      return rank(left) - rank(right) || right.updatedAt.localeCompare(left.updatedAt);
    });
  const errorText = (mission: Mission) => (errorFor() === mission.id ? props.error : null);
  const act = (mission: Mission, action: MissionAction) => {
    setErrorFor(mission.id);
    props.onAction(mission, action);
  };
  return (
    <div class="mission-panel">
      <Show
        when={props.editing}
        fallback={
          <>
            <div class="mission-panel-toolbar">
              <Button type="button" size="sm" variant="outline" onClick={() => props.onEdit({ mission: null })}>
                <Plus aria-hidden="true" />
                {t("mission.create")}
              </Button>
            </div>
            <Show when={!props.loading} fallback={<p class="mission-panel-empty">{t("mission.loading")}</p>}>
              <Show when={props.missions.length > 0} fallback={<p class="mission-panel-empty">{t("mission.empty")}</p>}>
                <ul class="mission-panel-list">
                  <For each={ordered()} keyed={(mission) => mission.id}>
                    {(mission) => (
                      <li class="mission-panel-item">
                        <MissionCard
                          mission={mission()}
                          now={props.now}
                          busy={props.busyId === mission().id}
                          error={errorText(mission())}
                          onAction={(action) => act(mission(), action)}
                          onAnswer={(answer) => {
                            setErrorFor(mission().id);
                            return props.onAnswer(mission(), answer);
                          }}
                        />
                        <div class="mission-panel-item-tools">
                          <Show when={!missionEnded(mission().state)}>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={props.busyId === mission().id}
                              onClick={() => props.onEdit({ mission: mission() })}
                            >
                              <Pencil aria-hidden="true" />
                              {t("mission.action.edit")}
                            </Button>
                          </Show>
                          <Show when={!missionActive(mission())}>
                            <Button
                              type="button"
                              size="xs"
                              variant="destructive-ghost"
                              disabled={props.busyId === mission().id}
                              onClick={() => {
                                setErrorFor(mission().id);
                                props.onDelete(mission());
                              }}
                            >
                              <Trash2 aria-hidden="true" />
                              {t("mission.action.delete")}
                            </Button>
                          </Show>
                        </div>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </Show>
            <Show when={props.error && errorFor() === null}>
              <p class="mission-error" role="alert">
                {props.error}
              </p>
            </Show>
          </>
        }
      >
        {(target) => (
          <MissionEditor
            mission={target().mission}
            kept={target().kept}
            notice={props.editorNotice}
            now={props.now}
            busy={props.busyId !== null}
            error={props.error}
            onSave={(draft, start) => props.onSave(target().mission, draft, start)}
            onDirtyChange={props.onDirtyChange}
            onDraftChange={props.onDraftChange}
            onCancel={() => props.onEdit(null)}
          />
        )}
      </Show>
    </div>
  );
}
