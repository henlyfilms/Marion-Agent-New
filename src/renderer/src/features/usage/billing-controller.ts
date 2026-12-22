import type { BillingOverview } from "@marion/contracts/ipc";
import type { BillingActions } from "@marion/ui/features/usage/BillingView";
import { errorReference } from "@marion/user-errors";
import { createStore } from "solid-js";
import type { UsagePort } from "./usage-port";

interface BillingState {
  overview: BillingOverview | null;
  refreshing: boolean;
  failed: boolean;
  errorReference: string | null;
}

let lastOverview: BillingOverview | null = null;

export interface BillingController {
  readonly state: Readonly<BillingState>;
  readonly actions: BillingActions;
  open: () => Promise<void>;
  refresh: () => Promise<void>;
}

export function createBillingController(port: () => UsagePort): BillingController {
  const [state, setState] = createStore<BillingState>({
    overview: lastOverview,
    refreshing: false,
    failed: false,
    errorReference: null,
  });
  let answered = 0;
  let asked = 0;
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
  const refresh = async () => {
    if (state.refreshing) return;
    setState((draft) => {
      draft.refreshing = true;
    });
    try {
      const overview = await port().billing.overview({ refresh: true });
      show(++asked, overview);
    } catch (error) {
      setState((draft) => {
        draft.failed = true;
        draft.errorReference = errorReference(error);
      });
    } finally {
      setState((draft) => {
        draft.refreshing = false;
      });
    }
  };
  return {
    get state() {
      return state;
    },
    refresh,
    async open() {
      const order = ++asked;
      const saved = port()
        .billing.overview({ refresh: false })
        .then((overview) => show(order, overview))
        .catch(() => undefined);
      await Promise.all([saved, refresh()]);
    },
    actions: {
      savePlan: async (input) => {
        await change(port().billing.savePlan(input));
        void refresh();
      },
      addPayments: (input) => change(port().billing.addPayments(input)),
      editPayment: (input) => change(port().billing.editPayment(input)),
      removePayment: (id) => change(port().billing.removePayment({ id })),
    },
  };
}
