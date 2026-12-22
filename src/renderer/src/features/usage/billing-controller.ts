import { type BillingOverview, LOCAL_SERVER_ID } from "@marion/contracts/ipc";
import type { BillingActions, BillingAgent } from "@marion/ui/features/usage/BillingView";
import { errorReference } from "@marion/user-errors";
import { createStore } from "solid-js";
import type { UsagePort } from "./usage-port";

export const BILLING_REFRESH_MS = 5 * 60_000;

interface BillingState {
  overview: BillingOverview | null;
  agents: BillingAgent[] | null;
  refreshing: boolean;
  failed: boolean;
  errorReference: string | null;
}

let lastOverview: BillingOverview | null = null;

export interface BillingController {
  readonly state: Readonly<BillingState>;
  readonly actions: BillingActions;
  watch: () => () => void;
}

export function createBillingController(port: () => UsagePort): BillingController {
  const [state, setState] = createStore<BillingState>({
    overview: lastOverview,
    agents: null,
    refreshing: false,
    failed: false,
    errorReference: null,
  });
  let answered = 0;
  let asked = 0;
  let watching = false;
  let running: Promise<void> | null = null;
  let changedWhileRunning = false;
  let agentChange: Promise<void> = Promise.resolve();

  const show = (order: number, overview: BillingOverview) => {
    if (order < answered) return;
    answered = order;
    lastOverview = overview;
    setState((draft) => {
      draft.overview = overview;
      draft.failed = false;
      draft.errorReference = null;
    });
  };
  const change = async (work: Promise<BillingOverview>) => {
    const overview = await work;
    show(++asked, overview);
  };
  const readAgents = async () => {
    const agents = await port()
      .agent.listAgents(LOCAL_SERVER_ID)
      .catch(() => null);
    if (agents === null) return;
    setState((draft) => {
      draft.agents = agents.map(({ id, name }) => ({ id, name }));
    });
  };
  const readOverview = async () => {
    try {
      const overview = await port().billing.overview({ refresh: true });
      show(++asked, overview);
    } catch (error) {
      setState((draft) => {
        draft.failed = true;
        draft.errorReference = errorReference(error);
      });
    }
  };
  const readAll = async () => {
    setState((draft) => {
      draft.refreshing = true;
    });
    do {
      changedWhileRunning = false;
      await Promise.all([readOverview(), readAgents()]);
    } while (changedWhileRunning && watching);
    running = null;
    setState((draft) => {
      draft.refreshing = false;
    });
  };
  const refresh = () => {
    running ??= readAll();
    return running;
  };
  const refreshAfterChange = () => {
    if (!watching) return;
    if (running) changedWhileRunning = true;
    else void refresh();
  };
  const showSaved = async () => {
    const order = ++asked;
    const overview = await port()
      .billing.overview({ refresh: false })
      .catch(() => null);
    if (overview) show(order, overview);
  };

  return {
    get state() {
      return state;
    },
    watch() {
      let timer: number | undefined;
      const stop = () => {
        watching = false;
        window.clearInterval(timer);
        timer = undefined;
      };
      const follow = () => {
        if (document.visibilityState === "hidden") {
          stop();
          return;
        }
        if (watching) return;
        watching = true;
        void refresh();
        timer = window.setInterval(() => void refresh(), BILLING_REFRESH_MS);
      };
      document.addEventListener("visibilitychange", follow);
      void showSaved();
      follow();
      return () => {
        document.removeEventListener("visibilitychange", follow);
        stop();
      };
    },
    actions: {
      savePlan: async (input) => {
        await change(port().billing.savePlan(input));
        refreshAfterChange();
      },
      addPayments: (input) => change(port().billing.addPayments(input)),
      editPayment: (input) => change(port().billing.editPayment(input)),
      removePayment: (id) => change(port().billing.removePayment({ id })),
      ignoreMail: (id) => change(port().billing.ignoreMail({ id })),
      saveKey: async (input) => {
        await change(port().billing.saveKey(input));
        refreshAfterChange();
      },
      saveBalance: (input) => change(port().billing.saveBalance(input)),
      setAgent: (agentId, enabled) => {
        const work = agentChange.then(() => {
          const others = (lastOverview?.agentIds ?? []).filter((id) => id !== agentId);
          return change(port().billing.setAgents({ agentIds: enabled ? [...others, agentId] : others }));
        });
        agentChange = work.catch(() => undefined);
        return work;
      },
      refresh,
    },
  };
}
