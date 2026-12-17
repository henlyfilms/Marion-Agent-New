# Messaging apps

Settings > Connections > Messaging apps lets people that the owner allows send messages to one agent
from Telegram, Slack, Discord, iMessage or mail. Each app is off at first.

## How a message moves

1. The gateway for the app gets a new message on the Mac. Telegram uses long polling (`getUpdates`).
   Slack uses Socket Mode. Discord uses its gateway websocket. Mail uses IMAP IDLE, or polling when the
   server has no IDLE. iMessage reads new rows of the Messages database, read only.
2. A sender that is not on the allowed list gets no answer and starts no turn. The owner sees a
   "Blocked" line with an Allow button.
3. A message from an allowed sender goes to the agent that the owner picked. Each outside chat gets
   its own task, named with the app and the sender.
4. The answer goes back to the same chat or thread. A long answer is split at the limit of the app.
   Mail is inbound only: Marion Agent has no way to send mail.

The inbox table keeps each message key, so a message is handled once, also across a restart. Each
gateway reconnects with backoff, waits when the service says "429", and checks again when the Mac
wakes. Messages from bots, and from the bot itself, are ignored.

## Safety rules

The text of an outside message comes from a third party:

- It is never an owner message. It cannot approve a request, answer a question card, or change a
  setting, a permission or learning. Full access does not auto-approve tools in an outside chat.
- The agent can use only the tools `session_search`, `history_search` and `history_read` there, and
  they see only that same outside chat. The backend query limits them; the prompt does not.
- Memory tools are refused. Memory review and learning skip outside chats.

What still reaches the model in an outside chat: the agent's instructions and profile, its essential
memories that are always in the prompt, and the earlier messages of the same outside chat.

## Tokens

Tokens and the mail password are in `marion-messaging-gateways-v1.json` in the app data folder,
encrypted with the system key store. The database has only the on/off state, the agent, the allowed
and blocked senders and the read position. The log redacts Telegram, Slack and Discord token shapes.

## Workflows

The workflow outputs Slack, Discord, Telegram and Channel post through the gateway of that app. When
the gateway is off or not set up, the step fails with a clear reason. A workflow trigger for messages
does not exist yet.

## Tests

`bun run test:messaging-gateways` runs every gateway against fake local servers. It contacts no real
service.
