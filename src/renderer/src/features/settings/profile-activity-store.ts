import {
  analyticsRange,
  type ClientAgentModelOption,
  type ClientAgentSummary,
  type HostAnalytics,
  LOCAL_SERVER_ID,
  modelLabelOrId,
} from "@marion/contracts/ipc";
import type { ProfileActivityPhase } from "@marion/ui/features/settings/ProfileActivity";
import type { ProfileActivityState } from "@marion/ui/features/settings/SettingsProfileTab";
import { errorReference } from "@marion/user-errors";
import { createEffect, createStore, untrack } from "solid-js";
import { createBackgroundRefresh } from "../usage/background-refresh";
import { usagePort } from "../usage/usage-port";
import { settingsPort } from "./settings-port";

const PROFILE_DAYS = 365;

export function createProfileActivityStore(
  isActive: () => boolean,
  createShareImage: NonNullable<ProfileActivityState["onCreateShareImage"]>,
): ProfileActivityState {
  const [state, setState] = createStore<{
    phase: ProfileActivityPhase;
    report: HostAnalytics | null;
    agents: ClientAgentSummary[];
    models: ClientAgentModelOption[];
    errorReference: string | null;
  }>({ phase: "loading", report: null, agents: [], models: [], errorReference: null });
  let generation = 0;

  async function load(): Promise<void> {
    const request = ++generation;
    const background = untrack(() => state.report !== null);
    if (!background)
      setState((draft) => {
        draft.phase = "loading";
        draft.errorReference = null;
      });
    const { startDate, endDate, timeZone } = analyticsRange("profile", PROFILE_DAYS);
    try {
      const [report, agents, models] = await Promise.all([
        usagePort().agent.getHostAnalytics({ startDate, endDate, timeZone }, LOCAL_SERVER_ID),
        usagePort().agent.listAgents(LOCAL_SERVER_ID),
        settingsPort().agent.listModels(),
      ]);
      if (request !== generation) return;
      setState((draft) => {
        draft.report = report;
        draft.agents = agents;
        draft.models = models;
        draft.phase = report ? "ready" : "unsupported";
      });
    } catch (error) {
      if (request !== generation || background) return;
      setState((draft) => {
        draft.phase = "error";
        draft.errorReference = errorReference(error);
      });
    }
  }

  createEffect(isActive, (active) => {
    if (!active) {
      generation++;
      return;
    }
    void load();
    const refresh = createBackgroundRefresh(load);
    const unsubscribe = usagePort().agent.onScopedEvent(({ serverId, event }) => {
      if (serverId === LOCAL_SERVER_ID && event.type === "turn-completed") refresh.request();
    });
    return () => {
      refresh.dispose();
      unsubscribe();
    };
  });

  return {
    get phase() {
      return state.phase;
    },
    get report() {
      return state.report;
    },
    get agents() {
      return state.agents;
    },
    get errorReference() {
      return state.errorReference;
    },
    modelName: (provider: string, model: string) =>
      modelLabelOrId(model, state.models.find((option) => option.provider === provider && option.id === model)?.name),
    onRetry: () => void load(),
    onCreateShareImage: createShareImage,
  };
}
