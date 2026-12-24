import {
  addBillingMonths,
  BILLING_LIMITS,
  type BillingApiCredit,
  type BillingMail,
  type BillingOverview,
  type BillingPayment,
  type BillingPlan,
  type BillingWarning,
  type MarionDesktopApi,
  sumBillingAmounts,
} from "@marion/contracts/ipc";

function mockPlan(change: Partial<BillingPlan> & Pick<BillingPlan, "provider">): BillingPlan {
  return {
    state: "ready",
    name: null,
    nameSource: null,
    priceUsd: null,
    interval: "month",
    lastPaidUsd: null,
    lastPaidDate: null,
    periodStart: null,
    nextDate: null,
    dateSource: null,
    dateReadOn: null,
    renews: true,
    periodValueUsd: null,
    periodValueSince: change.periodStart ?? null,
    periodValuePartial: false,
    detectedName: change.name ?? null,
    choice: null,
    ...change,
  };
}

function mockCredit(change: Partial<BillingApiCredit> & Pick<BillingApiCredit, "provider">): BillingApiCredit {
  return {
    report: "ready",
    readAt: null,
    boughtUsd: 0,
    paidUsd: 0,
    usedUsd: null,
    monthUsedUsd: null,
    leftUsd: null,
    leftSource: null,
    leftReadOn: null,
    leftFollowsUse: false,
    localMonthUsd: null,
    localMonthPartial: false,
    ...change,
  };
}

export function mockBilling(): MarionDesktopApi["billing"] {
  const today = new Date().toISOString().slice(0, 10);
  const month = today.slice(0, 7);
  const day = (offset: number) => new Date(Date.parse(today) + offset * 86_400_000).toISOString().slice(0, 10);
  const earlier = (months: number) => addBillingMonths(day(-3), -months);
  let payments: BillingPayment[] = [
    {
      id: "mock-1",
      service: "claude",
      date: earlier(0),
      amountUsd: 99.14,
      taxUsd: 8.14,
      note: "Max 5x",
      source: "receipt",
    },
    {
      id: "mock-2",
      service: "claude",
      date: earlier(1),
      amountUsd: 21.25,
      taxUsd: 1.25,
      note: "Pro",
      source: "receipt",
    },
    {
      id: "mock-3",
      service: "claude-api",
      date: earlier(1),
      amountUsd: 25,
      taxUsd: null,
      note: "Credits",
      source: "receipt",
    },
    {
      id: "mock-4",
      service: "openai-api",
      date: earlier(2),
      amountUsd: 10,
      taxUsd: null,
      note: "Credits",
      source: "pasted",
    },
    {
      id: "mock-5",
      service: "chatgpt",
      date: earlier(2),
      amountUsd: -20,
      taxUsd: null,
      note: "Refund",
      source: "typed",
    },
    {
      id: "life:mock-6",
      service: "google",
      date: earlier(0),
      amountUsd: 19.99,
      taxUsd: null,
      note: "Google AI Pro",
      source: "life",
    },
  ];
  let plans: BillingPlan[] = [
    mockPlan({
      provider: "claude",
      name: "Max 5x",
      nameSource: "receipt",
      priceUsd: 99.14,
      lastPaidUsd: 99.14,
      lastPaidDate: earlier(0),
      periodStart: earlier(0),
      nextDate: day(4),
      dateSource: "receipt",
      periodValueUsd: 1284.5,
    }),
    mockPlan({
      provider: "chatgpt",
      name: "Pro 5x",
      nameSource: "provider",
      periodStart: day(-25),
      nextDate: day(5),
      dateSource: "provider",
      dateReadOn: day(-2),
      renews: false,
      periodValueUsd: 412.08,
    }),
    mockPlan({ provider: "google", state: "signed-out", periodValueUsd: 507.4, periodValueSince: `${month}-01` }),
  ];
  let credits: BillingApiCredit[] = [
    mockCredit({
      provider: "claude-api",
      readAt: new Date().toISOString(),
      boughtUsd: 25,
      paidUsd: 25,
      usedUsd: 21.4,
      monthUsedUsd: 6.2,
      localMonthUsd: 4.1,
      leftUsd: 3.6,
      leftSource: "calculated",
      leftReadOn: today,
    }),
    mockCredit({
      provider: "openai-api",
      report: "no-key",
      boughtUsd: 10,
      paidUsd: 10,
      leftUsd: 7.15,
      leftSource: "typed",
      leftReadOn: day(-6),
    }),
    mockCredit({ provider: "gemini-api", report: "no-report" }),
  ];
  let unread: BillingMail[] = [
    {
      id: "mock-mail",
      account: "owner@example.com",
      from: "googleplay-noreply@google.com",
      subject: "Your Google AI receipt",
      date: day(-1),
      problem: "currency",
      service: "google",
      amountUsd: null,
    },
  ];
  let agentIds: string[] = [];
  let count = 0;
  const warnings = (): BillingWarning[] => [
    ...credits.flatMap(({ provider, leftUsd }): BillingWarning[] =>
      leftUsd !== null && leftUsd < BILLING_LIMITS.lowCreditUsd ? [{ kind: "low-credit", provider, leftUsd }] : [],
    ),
    { kind: "renews-soon", provider: "claude", date: day(4), amountUsd: 99.14 },
    { kind: "ends-soon", provider: "chatgpt", date: day(5) },
    { kind: "no-receipt", provider: "google", date: day(-3) },
    { kind: "changed", provider: "claude", date: earlier(0), change: "plan", from: "Pro", to: "Max 5x" },
  ];
  const overview = (): BillingOverview => {
    const listed = [...payments].sort((a, b) => b.date.localeCompare(a.date));
    const paid = (prefix: string) =>
      sumBillingAmounts(listed.filter((payment) => payment.date.startsWith(prefix)).map((entry) => entry.amountUsd));
    const known = credits.flatMap((credit) => credit.leftUsd ?? []);
    return {
      today,
      plans,
      credits,
      modal: { state: "ready", readAt: new Date().toISOString(), usedUsd: 24.36, coveredUsd: 24.36, billedUsd: 0 },
      colab: {
        state: "ready",
        readAt: new Date().toISOString(),
        balanceUnits: 1107.14,
        unitsPerHour: 2.17,
        monthUnits: 50.99,
      },
      receipts: {
        state: "ready",
        accounts: ["owner@example.com"],
        inboxOnly: false,
        missed: false,
        readAt: new Date().toISOString(),
        unread,
      },
      life: { state: "ready", readAt: new Date().toISOString(), found: 1 },
      payments: listed,
      months: [0, -1, -2, -3].map((offset) => {
        const entry = addBillingMonths(`${month}-01`, offset).slice(0, 7);
        return {
          month: entry,
          paidUsd: paid(entry),
          apiUsedUsd: offset === 0 ? 6.2 : null,
          modalUsedUsd: offset === 0 ? 24.36 : 0,
          colabUnits: offset === 0 ? 50.99 : null,
        };
      }),
      totals: {
        monthUsd: paid(month),
        yearUsd: paid(today.slice(0, 4)),
        allUsd: paid(""),
        since: listed.at(-1)?.date ?? null,
        creditLeftUsd: known.length === 0 ? null : sumBillingAmounts(known),
        creditMissing: credits.filter((credit) => credit.leftUsd === null).map((credit) => credit.provider),
      },
      warnings: warnings(),
      agentIds,
      valueState: "ready",
      monthPlanValueUsd: 1696.58,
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
              name: choice.name ?? plan.detectedName,
              nameSource: choice.name === null ? plan.nameSource : "user",
              priceUsd: choice.priceUsd ?? plan.lastPaidUsd,
              ...(choice.nextDate === null ? {} : { nextDate: choice.nextDate, dateSource: "user" as const }),
            }
          : plan,
      );
      return overview();
    },
    addPayments: async ({ service, source, payments: added, mailId }) => {
      payments = [
        ...payments,
        ...added.map(
          (entry): BillingPayment => ({
            ...entry,
            service,
            source,
            taxUsd: null,
            id: `mock-new-${count++}`,
          }),
        ),
      ];
      unread = unread.filter((mail) => mail.id !== mailId);
      return overview();
    },
    editPayment: async (input) => {
      payments = payments.map((payment) =>
        payment.id === input.id ? { ...payment, ...input, source: "typed" } : payment,
      );
      return overview();
    },
    removePayment: async ({ id }) => {
      payments = payments.filter((payment) => payment.id !== id);
      return overview();
    },
    ignoreMail: async ({ id }) => {
      unread = unread.filter((mail) => mail.id !== id);
      return overview();
    },
    saveKey: async ({ provider, key }) => {
      credits = credits.map((credit) => {
        if (credit.provider !== provider) return credit;
        if (key === null) return { ...credit, report: "no-key", readAt: null, usedUsd: null, monthUsedUsd: null };
        return { ...credit, report: "ready", readAt: new Date().toISOString(), usedUsd: 2.85, monthUsedUsd: 1.1 };
      });
      return overview();
    },
    saveBalance: async ({ provider, balanceUsd }) => {
      credits = credits.map((credit) =>
        credit.provider === provider
          ? {
              ...credit,
              leftUsd: balanceUsd,
              leftSource: balanceUsd === null ? null : "typed",
              leftReadOn: balanceUsd === null ? null : today,
              leftFollowsUse: balanceUsd !== null && credit.report === "ready",
            }
          : credit,
      );
      return overview();
    },
    setAgents: async (input) => {
      agentIds = input.agentIds;
      return overview();
    },
  };
}
