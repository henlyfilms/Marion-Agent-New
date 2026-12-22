import {
  addBillingMonths,
  type BillingOverview,
  type BillingPayment,
  type BillingPlan,
  type MarionDesktopApi,
  sumBillingPayments,
} from "@marion/contracts/ipc";

function mockPlan(change: Partial<BillingPlan> & Pick<BillingPlan, "provider" | "name" | "priceUsd">): BillingPlan {
  return {
    state: "ready",
    readAt: new Date().toISOString(),
    priceSource: "list",
    interval: "month",
    periodStart: null,
    nextDate: null,
    dateSource: null,
    renews: true,
    periodValueUsd: null,
    periodValuePartial: false,
    detected: { name: change.name, priceUsd: change.priceUsd },
    choice: null,
    ...change,
  };
}

export function mockBilling(): MarionDesktopApi["billing"] {
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const lastMonth = addBillingMonths(`${month}-01`, -1).slice(0, 7);
  let payments: BillingPayment[] = [
    { id: "mock-1", service: "claude", date: `${lastMonth}-09`, amountUsd: 106.25, note: "Max 5x", state: "confirmed" },
    {
      id: `period:chatgpt:${lastMonth}-16`,
      service: "chatgpt",
      date: `${lastMonth}-16`,
      amountUsd: 100,
      note: "Pro 5x",
      state: "estimated",
    },
    {
      id: `period:claude:${addBillingMonths(`${lastMonth}-09`, -1)}`,
      service: "claude",
      date: addBillingMonths(`${lastMonth}-09`, -1),
      amountUsd: null,
      note: "",
      state: "unknown",
    },
  ];
  let plans: BillingPlan[] = [
    mockPlan({
      provider: "claude",
      name: "Max 5x",
      priceUsd: 100,
      periodStart: `${lastMonth}-09`,
      nextDate: addBillingMonths(`${month}-09`, 1),
      dateSource: "estimated",
      periodValueUsd: 1284.5,
    }),
    mockPlan({
      provider: "chatgpt",
      name: "Pro 5x",
      priceUsd: 100,
      periodStart: `${lastMonth}-16`,
      nextDate: addBillingMonths(`${month}-16`, 1),
      dateSource: "provider",
      renews: false,
      periodValueUsd: 412.08,
    }),
    mockPlan({ provider: "google", name: null, priceUsd: null }),
  ];
  let count = 0;
  const overview = (): BillingOverview => {
    const listed = [...payments].sort((a, b) => b.date.localeCompare(a.date));
    const within = (prefix: string) => sumBillingPayments(listed.filter((payment) => payment.date.startsWith(prefix)));
    return {
      today,
      plans,
      modal: { state: "ready", readAt: new Date().toISOString(), usedUsd: 24.36, coveredUsd: 24.36, billedUsd: 0 },
      colab: {
        state: "ready",
        readAt: new Date().toISOString(),
        balanceUnits: 1107.14,
        unitsPerHour: 2.17,
        monthUnits: 50.99,
        monthListUsd: 5.09,
      },
      payments: listed,
      months: [month, lastMonth].map((entry) => ({
        month: entry,
        ...within(entry),
        modalUsedUsd: entry === month ? 24.36 : 0,
        colabUnits: entry === month ? 50.99 : null,
      })),
      totals: { month: within(month), year: within(today.slice(0, 4)), all: within("") },
      valueState: "ready",
      monthPlanValueUsd: 1696.58,
      monthApiUseUsd: 0,
      monthValuePartial: false,
      valueMissing: [],
    };
  };
  return {
    overview: async () => overview(),
    savePlan: async ({ provider, interval, ...choice }) => {
      plans = plans.map((plan) =>
        plan.provider === provider
          ? {
              ...plan,
              interval,
              choice,
              name: choice.name ?? plan.detected.name,
              priceUsd: choice.priceUsd ?? plan.detected.priceUsd,
              priceSource: choice.priceUsd === null ? "list" : "user",
              ...(choice.nextDate === null ? {} : { nextDate: choice.nextDate, dateSource: "user" as const }),
            }
          : plan,
      );
      return overview();
    },
    addPayments: async ({ service, payments: added }) => {
      payments = [
        ...payments.filter(
          (payment) =>
            payment.state === "confirmed" ||
            payment.service !== service ||
            !added.some((entry) => entry.date === payment.date),
        ),
        ...added.map((entry): BillingPayment => ({ ...entry, service, id: `mock-new-${count++}`, state: "confirmed" })),
      ];
      return overview();
    },
    editPayment: async (input) => {
      payments = payments.map((payment) => (payment.id === input.id ? { ...input, state: "confirmed" } : payment));
      return overview();
    },
    removePayment: async ({ id }) => {
      payments = payments.filter((payment) => payment.id !== id);
      return overview();
    },
  };
}
