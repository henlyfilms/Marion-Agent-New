import { defineMessages } from "../../../message";

export const messages = defineMessages("error.billing", {
  "error.billing.mediaSignInRequired": "Sign in or use a server to generate with credits.",
  "error.billing.paymentGone": "This payment is no longer in the list.",
  "error.billing.futureDate": "The date of a payment cannot be in the future.",
  "error.billing.farDate": "The next billing date is too far away for this plan. Check the date and how often you pay.",
  "error.billing.tooManyPayments": "The payment list is full. Delete old payments first.",
});
