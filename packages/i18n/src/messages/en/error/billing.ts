import { defineMessages } from "../../../message";

export const messages = defineMessages("error.billing", {
  "error.billing.mediaModelUnavailable": "This model is not available for generation with credits.",
  "error.billing.mediaRequestRefused": "The model refused this generation. No credits were used.",
  "error.billing.mediaContentRefused":
    "The model's safety check refused the prompt or the pictures. It often refuses real people, famous characters, brands, violence and adult content. Change them and try again. No credits were used.",
  "error.billing.mediaSignInRequired": "Sign in or use a server to generate with credits.",
});
