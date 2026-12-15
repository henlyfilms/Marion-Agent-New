import type { Mission } from "@marion/contracts/ipc";
import { ComposerStackCard } from "@marion/ui/features/conversation/ComposerStackCard";
import { MissionCard } from "@marion/ui/features/missions/MissionCard";
import { missionActive } from "@marion/ui/features/missions/mission-view";
import { requestMissionsOpen } from "./mission-open-request";
import { createMissionsStore } from "./missions-store";

export interface MissionComposerCardProps {
  agentId: string | null;
  onOpen?: (() => void) | undefined;
}

function shownMission(missions: readonly Mission[]): Mission | null {
  return (
    missions.find(missionActive) ??
    missions.find((mission) => mission.state === "draft" && mission.proposedBy === "agent") ??
    null
  );
}

export function MissionComposerCard(props: MissionComposerCardProps) {
  const store = createMissionsStore(() => props.agentId);
  return (
    <ComposerStackCard when={shownMission(store.missions())}>
      {(mission) => (
        <MissionCard
          class="mission-composer-card"
          compact
          mission={mission()}
          now={store.now()}
          busy={store.busyId() === mission().id}
          error={store.error()}
          onAction={(action) => void store.act(mission(), action)}
          onAnswer={(answer) => void store.answer(mission(), answer)}
          onOpen={
            props.onOpen
              ? () => {
                  const id = props.agentId;
                  if (id) requestMissionsOpen(id);
                  props.onOpen?.();
                }
              : undefined
          }
        />
      )}
    </ComposerStackCard>
  );
}
