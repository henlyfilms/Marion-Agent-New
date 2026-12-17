import { defineMessages } from "../../../message";

export const messages = defineMessages("error.messaging", {
  "error.messaging.gateway.senderMissing": "Type the ID of the sender or the chat.",
  "error.messaging.gateway.sendersFull": "You can allow {limit} senders or fewer. Remove one first.",
  "error.messaging.gateway.unknownPlatform": "This messaging connection does not exist.",
});
