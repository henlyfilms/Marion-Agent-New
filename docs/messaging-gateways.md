# Messaging apps

Settings > Connections > Messaging apps lets people that the owner allows send messages to one agent
from Telegram, Slack, Discord, iMessage or mail. Each app is off at first.

## How a message moves

1. The gateway for the app gets a new message on the Mac. Telegram uses long polling (`getUpdates`).
   Slack uses Socket Mode. Discord uses its gateway websocket. Mail uses IMAP IDLE, or polling when the
   server has no IDLE. iMessage reads new rows of the Messages database, read only.
2. A sender that is not on the allowed list gets no answer and starts no turn. The owner sees a
   "Blocked" line with an Allow button. An allowed "chat" (a group) lets each member of that chat
   write to the agent; Settings says so on the line of that chat.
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
  setting, a permission or learning. Memory review and learning skip outside chats.
- The rule belongs to the thread (the task of that chat), not to one turn. It also holds when the
  owner writes in that thread, after a restart, a resume, a compaction or a provider restart.

### Which providers can answer

Only an agent on **Codex**, **Claude** or **Ollama** (with its OpenAI-compatible endpoints) can answer
an outside chat. Settings lists only such agents. Every other provider (Grok, OpenCode, Antigravity,
Cline, Pi, Muse, Inception, DeepSeek, OpenRouter, Hermes, Kimi, Devin, Copilot, Mistral and ACP
agents) is refused: no turn starts, the message is marked failed, and Settings shows the app as
"Paused" with the reason. The check runs again before each turn, so a later provider change or a
fallback to such a provider also starts no turn.

### What the provider gets in an outside thread

| Provider | Enforced limit |
| --- | --- |
| Codex | Its own Codex process with its own Codex home (see below). Read-only sandbox, approval policy "never", shell, unified exec, patch, apps, plugins, hooks, sub-agents, browser, computer use, memories, image tools and web search off, every MCP server of the Codex config off. Each command, file change and permission request of the thread is declined at once, also with Full access. Each turn sends the read-only sandbox and "never" again. |
| Claude | No built-in tools (`tools: []`), permission mode "default", never bypass, no user, project or local settings, no plugins or skills, no MCP server but Marion's own with only the chat tools. A PreToolUse hook and the permission callback refuse every other tool. Full access changes nothing here. |
| Ollama | Only the chat tools are offered to the model. |

The only tools are `marion.tool_search`, `marion.tool_describe` and `marion.tool_call` for
`session_search`, `history_search` and `history_read`. They see only that same outside chat; the
backend query limits them, not the prompt. Marion's tool router refuses every other Marion tool.

The prompt has only the agent's name, title and role (description), and the messages of that same
outside chat. It has no memories, no other chats or routine digests, no skills list, no instruction
files and no workspace path. The working folder is an empty `outside-chats` folder in the app data.

### The Codex home of outside chats

Codex always adds the global `AGENTS.md` or `AGENTS.override.md` of its Codex home, and no setting
turns that off. So outside chats of a Codex agent run in a separate Codex app-server process, one per
agent, with `CODEX_HOME` set to a folder in the app data (`outside-chat-codex/<id>`, only the owner can
open it). That folder has:

- links to `auth.json` and `auth.lock` of the owner's Codex home (or of the added account), so sign-in
  and token refresh are shared with the owner's own Codex. Marion Agent makes no copy of a token.
- a `config.toml` with only the model and sign-in settings of the owner's config (model, model
  provider and provider list without bearer tokens, base URLs, login method, credential store).

Marion Agent removes `AGENTS.md`, `AGENTS.override.md`, `hooks.json`, `skills`, `memories`, `rules`,
`plugins` and `prompts` there each time it starts that process. It never writes in the owner's
`~/.codex`; Codex itself writes a refreshed token through the link, as it does for every Codex process.
If the owner's Codex home has no `auth.json` and `auth.lock` (for example a sign-in kept only in the
key chain), Codex cannot answer an outside chat, and the message fails with that reason.

Limits: the owner's skills, hooks and MCP servers of that Codex home are not there, and the history of
outside chats stays in that folder, not in the owner's Codex history. The model provider gets the
outside text and the answer.

### Mail sender check

The From line of a mail can be false. Marion Agent reads the topmost `Authentication-Results` header,
which the owner's own mail server adds. Its server name (authserv-id) must be the one in the mail
setup ("Mail server name", `mx.google.com` for Gmail when empty, else the IMAP host). The header must
show `dmarc=pass` for the From domain, or `dkim=pass` or `spf=pass` for a domain that matches the From
domain or one of its subdomains. A header with `dmarc=fail` never counts, also when DKIM or SPF passes.
Without that, the sender shows as blocked with the reason, and no
turn starts. A server that adds no such header, or uses another name, blocks every sender until the
name is right.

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
service. Fake Codex and Claude providers try a shell, file reads of canary files, a patch,
permissions, web fetch, sub-agents and another MCP server in an outside thread with Full access, and
the check proves that nothing runs and no canary reaches the answer or the provider request.

`bun run test:outside-chat-codex` drives the real Codex program with a local fake model and no
network but `127.0.0.1`. It proves that only the chat tools are offered, that no global `AGENTS.md`,
`AGENTS.override.md`, folder `AGENTS.md`, skill, MCP server or file reaches the model, and that a token
refresh in the outside process is seen by the owner's process (and the other way round).

`bun run test:outside-chat-claude` drives the real Claude program through Marion's Claude client in
the same way. It plants a global and a folder `CLAUDE.md`, a skill, a user MCP server, user hooks and
a secret file. In an outside chat with Full access, only the chat tools are offered, every other tool
call is refused, nothing runs or is written, and no canary reaches the model. The owner chat of the
same program can read and write the file, which shows that the check is valid.
