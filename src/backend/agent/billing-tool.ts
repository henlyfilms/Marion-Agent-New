import type { BillingOverview } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Result } from "effect";
import { z } from "zod";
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
  read: () => Effect.Effect<BillingOverview, { cause: unknown }>;
}

export interface BillingToolCaller {
  agentId: string;
  fromMember: boolean;
  inChannel: boolean;
  askedByPerson: boolean;
}

function billingRefusal(billing: BillingToolHost, caller: BillingToolCaller): string | null {
  if (caller.fromMember) return "A team member's message cannot read billing.";
  if (caller.inChannel) return "Billing does not work in a channel. Tell the user to ask in this agent's own chat.";
  if (!billing.allows(caller.agentId)) return sourceText("error.billing.notShared");
  return caller.askedByPerson
    ? null
    : "Billing is read only when the user asks for it in a message. Tell the user to ask in this agent's own chat.";
}

function billingView(overview: BillingOverview) {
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
    })),
    apiCredits: overview.credits,
    modal: overview.modal,
    colab: overview.colab,
    receipts: {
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
) {
  if (!BILLING_TOOL_NAMES.has(tool)) return null;
  if (!billing) return marionToolFailure("Billing is not available on this Marion Agent.");
  const refusal = billingRefusal(billing, caller);
  if (refusal !== null) return marionToolFailure(refusal);
  yield* toolStep(() => readSchema.parse(args ?? {}));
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
