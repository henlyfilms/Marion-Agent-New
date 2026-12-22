import type { Mission, MissionAction } from "@marion/contracts/ipc";
import type { MissionDraft } from "@marion/ui/features/missions/MissionEditor";
import { useText } from "@marion/ui/text";
import { type Accessor, createEffect, createSignal, onCleanup } from "solid-js";

export interface MissionsStore {
  missions: Accessor<readonly Mission[]>;
  loading: Accessor<boolean>;
  loaded: Accessor<boolean>;
  busyId: Accessor<string | null>;
  error: Accessor<string | null>;
  now: Accessor<number>;
  save: (mission: Mission | null, draft: MissionDraft, start: boolean) => Promise<boolean>;
  act: (mission: Mission, action: MissionAction) => Promise<void>;
  answer: (mission: Mission, answer: string) => Promise<boolean>;
  remove: (mission: Mission) => Promise<void>;
  clearError: () => void;
}

const CLOCK_MS = 30_000;
const NEW_MISSION_BUSY = "new";

export function createMissionsStore(agentId: Accessor<string | null>): MissionsStore {
  const { t, errorMessage } = useText();
  const api = () => window.marion.missions;
  const [missions, setMissions] = createSignal<readonly Mission[]>([]);
  const [loading, setLoading] = createSignal(true);
  const [loaded, setLoaded] = createSignal(false);
  const [busyId, setBusyId] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [now, setNow] = createSignal(Date.now());
  const clock = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
  onCleanup(() => window.clearInterval(clock));

  let request = 0;
  const load = (id: string) => {
    const current = ++request;
    api()
      .list(id)
      .then((items) => {
        if (current !== request) return;
        setMissions(items);
        setLoaded(true);
        setNow(Date.now());
      })
      .catch((caught: unknown) => {
        if (current === request) setError(errorMessage(caught, t("mission.loadFailed")));
      })
      .finally(() => {
        if (current === request) setLoading(false);
      });
  };

  createEffect(agentId, (id) => {
    setMissions([]);
    setLoaded(false);
    setError(null);
    if (!id) {
      setLoading(false);
      return;
    }
    setLoading(true);
    load(id);
    return window.marion.agent.onEvent((event) => {
      if (event.type === "missions-changed" && event.agentId === id) load(id);
    });
  });

  const run = async <T>(busy: string, work: () => Promise<T>): Promise<T | null> => {
    setBusyId(busy);
    setError(null);
    try {
      return await work();
    } catch (caught) {
      setError(errorMessage(caught, t("mission.actionFailed")));
      return null;
    } finally {
      setBusyId(null);
      const id = agentId();
      if (id) load(id);
    }
  };

  return {
    missions,
    loading,
    loaded,
    busyId,
    error,
    now,
    clearError: () => setError(null),
    save: async (mission, draft, start) => {
      const id = agentId();
      if (!id) return false;
      const saved = await run(mission?.id ?? NEW_MISSION_BUSY, () =>
        mission
          ? api().update({ missionId: mission.id, ...draft })
          : api().create({ agentId: id, ...draft, criteria: draft.criteria.map((criterion) => criterion.text) }),
      );
      if (saved && start && saved.state === "draft")
        await run(saved.id, () => api().act({ missionId: saved.id, action: "start" }));
      return saved !== null;
    },
    act: async (mission, action) => {
      await run(mission.id, () => api().act({ missionId: mission.id, action }));
    },
    answer: async (mission, answer) => {
      const answered = await run(mission.id, () => api().answer({ missionId: mission.id, answer }));
      return answered !== null;
    },
    remove: async (mission) => {
      await run(mission.id, () => api().remove(mission.id));
    },
  };
}
