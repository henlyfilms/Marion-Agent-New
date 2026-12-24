import type { BillingOverview } from "@marion/contracts/ipc";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Result } from "effect";
import { z } from "zod";
import { ACCESS_REFUSED, type AccessAnswer } from "./bot-access";
import { marionToolFailure, marionToolResult } from "./routine-tools";
import { toolStep } from "./tool-operation";

const logger = createMarionLogger("billing-tool");

const LISTED_PAYMENTS = 200;
const readSchema = z.strictObject({});

export const BILLING_TOOL_DEFINITIONS = [
  {
    name: "billing_read",
    description: "Update and read the user's plans, billing dates, payments, API spend and credits.",
    shape: readSchema.shape,
  },
] as const;

export const BILLING_TOOL_NAMES: ReadonlySet<string> = new Set(BILLING_TOOL_DEFINITIONS.map((tool) => tool.name));

export interface BillingToolHost {
  allows: (agentId: string) => boolean;
  allow: (agentId: string) => Effect.Effect<unknown, unknown>;
  read: () => Effect.Effect<BillingOverview, { cause: unknown }>;
}

export interface BillingToolCaller {
  agentId: string;
  fromMember: boolean;
  inChannel: boolean;
  askedByPerson: boolean;
}

function billingRefusal(caller: BillingToolCaller): string | null {
  if (caller.fromMember) return "A team member's message cannot read billing.";
  if (caller.inChannel) return "Billing does not work in a channel. Tell the user to ask in this agent's own chat.";
  return caller.askedByPerson
    ? null
    : "Billing is read only when the user asks for it in a message. Tell the user to ask in this agent's own chat.";
}

const LIFE_STEPS = {
  "not-set-up": "Marion Life in Settings, Connections, for the AI subscriptions and expenses that the user keeps there",
  "needs-update": "Marion Life: it needs its newest version and database update before it can share AI payments",
  refused: "Marion Life again: it refused the key",
} as const;

function toConnect({ life, receipts, credits }: BillingOverview): string[] {
  const steps: string[] = [];
  if (life.state === "not-set-up" || life.state === "needs-update" || life.state === "refused")
    steps.push(LIFE_STEPS[life.state]);
  if (life.state === "ready" && life.found === 0)
    steps.push("the Claude, ChatGPT and Gemini subscriptions, which the user adds in Marion Life, Tracking");
  if (receipts.state === "not-set-up" && life.found === 0) steps.push("Gmail, for the receipts");
  if (receipts.state === "refused") steps.push("Gmail again: Google refused the sign-in");
  for (const { provider, report, leftUsd } of credits) {
    if (report === "no-key") steps.push(`${provider}: an Admin key, for the API use`);
    if (report === "refused") steps.push(`${provider}: a new Admin key, because the saved key was refused`);
    if (report === "no-report" && leftUsd === null) steps.push(`${provider}: the credit balance, which the user types`);
  }
  return steps;
}

const CONNECT_NEXT =
  "Tell the user what is missing or to check, and call marion.show_setting with usage.billing: its card opens Billing. When the user says that it is done, read billing again and tell them what changed. Never ask for a password or a key in the chat.";

function billingView(overview: BillingOverview) {
  const missing = toConnect(overview);
  return {
    today: overview.today,
    currency: "USD",
    paid: overview.totals,
    plans: overview.plans.map((plan) => ({
      service: plan.provider,
      plan: plan.name,
      planFrom: plan.nameSource,
      priceUsd: plan.priceUsd,
      each: plan.interval,
      lastPaidUsd: plan.lastPaidUsd,
      lastPaidDate: plan.lastPaidDate,
      nextDate: plan.nextDate,
      nextDateFrom: plan.dateSource,
      renews: plan.nextDate === null ? null : plan.renews,
      useValueAtApiPricesUsd: plan.periodValueUsd,
      useValueSince: plan.periodValueSince,
    })),
    apiCredits: overview.credits,
    modal: overview.modal,
    colab: overview.colab,
    toConnect: missing,
    ...(missing.length > 0 || overview.receipts.unread.length > 0 ? { next: CONNECT_NEXT } : {}),
    marionLife: overview.life,
    receipts: {
      gmailAccounts: overview.receipts.accounts.length,
      state: overview.receipts.state,
      readAt: overview.receipts.readAt,
      onlyInboxRead: overview.receipts.inboxOnly,
      someMailsNotRead: overview.receipts.missed,
      mailsToCheck: overview.receipts.unread.length,
    },
    months: overview.months.slice(0, 13),
    payments: overview.payments.slice(0, LISTED_PAYMENTS).map(({ service, date, amountUsd, taxUsd, source }) => ({
      service,
      date,
      amountUsd,
      taxUsd,
      source,
    })),
    aboutLifePayments:
      "A payment with the source life is a renewal day or an expense that the user keeps in Marion Life. The user can correct one payment in Billing, or the subscription in Marion Life.",
    paymentsInAll: overview.payments.length,
    warnings: overview.warnings,
  };
}

export const handleBillingTool = Effect.fn("BillingTools.handle")(function* (
  tool: string,
  args: unknown,
  billing: BillingToolHost | null,
  caller: BillingToolCaller,
  redact: (text: string) => string,
  askAccess: () => Effect.Effect<AccessAnswer>,
) {
  if (!BILLING_TOOL_NAMES.has(tool)) return null;
  if (!billing) return marionToolFailure("Billing is not available on this Marion Agent.");
  const refusal = billingRefusal(caller);
  if (refusal !== null) return marionToolFailure(refusal);
  yield* toolStep(() => readSchema.parse(args ?? {}));
  if (!billing.allows(caller.agentId)) {
    const answer = yield* askAccess();
    if (answer !== "given") return marionToolFailure(ACCESS_REFUSED[answer]);
  }
  const read = yield* Effect.result(billing.read());
  if (Result.isFailure(read)) {
    logger.warn("Could not read the billing for an agent.", toLogValue(read.failure.cause));
    return marionToolFailure("Could not read the billing data now. Tell the user to open Usage, Billing.");
  }
  const view = billingView(read.success);
  return marionToolResult(
    JSON.parse(JSON.stringify(view), (_key, value) => (typeof value === "string" ? redact(value) : value)),
  );
});
