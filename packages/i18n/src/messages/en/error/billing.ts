import { defineMessages } from "../../../message";

export const messages = defineMessages("error.billing", {
  "error.billing.mediaSignInRequired": "Sign in or use a server to generate with credits.",
  "error.billing.paymentGone": "This payment is no longer in the list.",
  "error.billing.futureDate": "The date of a payment cannot be in the future.",
  "error.billing.farDate": "The next billing date is too far away for this plan. Check the date and how often you pay.",
  "error.billing.notClaudeAdminKey":
    "This is not a Claude Admin key. An Admin key starts with sk-ant-admin. Make one in the Claude Console settings.",
  "error.billing.notOpenaiAdminKey":
    "This is not an OpenAI Admin key. An Admin key starts with sk-admin-. Make one in the OpenAI organization settings.",
  "error.billing.keyRefused": "The provider refused this key. Check that it can read usage and costs, then try again.",
  "error.billing.keyNotChecked": "Could not check this key now. Check your connection, then try again.",
  "error.billing.notShared":
    "This agent cannot read billing. The user can turn it on in Usage, Billing, under the bots that can read billing.",
  "error.billing.tooManyPayments": "The payment list is full. Delete old payments first.",
});
