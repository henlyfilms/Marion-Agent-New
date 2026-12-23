import { runCauseEffect } from "../../backend/effect-boundary";
import type { BillingService } from "../billing/billing-service";
import {
  parseBillingAddPaymentsInput,
  parseBillingAgentsInput,
  parseBillingBalanceInput,
  parseBillingEditPaymentInput,
  parseBillingKeyInput,
  parseBillingMailReference,
  parseBillingOverviewInput,
  parseBillingPaymentReference,
  parseBillingPlanInput,
} from "./billing-inputs";
import { type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";

export function billingIpcHandlers(billing: BillingService): Pick<IpcGroupHandlers, "billing"> {
  return {
    billing: {
      overview: payloadHandler(parseBillingOverviewInput, (input) => runCauseEffect(billing.overview(input.refresh))),
      savePlan: payloadHandler(parseBillingPlanInput, (input) => runCauseEffect(billing.savePlan(input))),
      addPayments: payloadHandler(parseBillingAddPaymentsInput, (input) => runCauseEffect(billing.addPayments(input))),
      editPayment: payloadHandler(parseBillingEditPaymentInput, (input) => runCauseEffect(billing.editPayment(input))),
      removePayment: payloadHandler(parseBillingPaymentReference, (input) =>
        runCauseEffect(billing.removePayment(input.id)),
      ),
      ignoreMail: payloadHandler(parseBillingMailReference, (input) => runCauseEffect(billing.ignoreMail(input.id))),
      saveKey: payloadHandler(parseBillingKeyInput, (input) => runCauseEffect(billing.saveKey(input))),
      saveBalance: payloadHandler(parseBillingBalanceInput, (input) => runCauseEffect(billing.saveBalance(input))),
      setAgents: payloadHandler(parseBillingAgentsInput, (input) => runCauseEffect(billing.setAgents(input.agentIds))),
    },
  };
}
