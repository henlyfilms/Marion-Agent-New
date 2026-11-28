### Changed

- The app is now Marion Agent, a personal app for one owner on macOS.
- Settings > Models sets the default provider, and the default model and effort of Codex, Gemini
  and Claude. New agents follow these defaults at Medium effort; existing agents keep their own.
- Claude Code runs in auto permission mode. When it cannot decide on a tool call, an approval card
  shows the tool and its input.
- At a confirmed usage limit, an agent continues on the next provider: Codex, then Gemini, then
  Claude Sonnet. The chat shows the switch and the reset time.
- Gemini and other ACP providers stop with their child processes.
- Some actions always need the owner's approval card, also for a Full access agent with
  auto-approve: sending email or messages to people outside the app, spending money, deleting
  agents or files outside the workspace, deploying, publishing or pushing, and quitting an app.
- A pending approval card is answered only by the owner. Routines, other agents and restarts do not
  answer or skip it, and each card takes one answer.
- Agents can send at most 8 hand-offs in one chain and 30 messages per pair in 10 minutes.
- One agent can be the executive: it shows first in the sidebar with a badge, and the team roster
  (`list_agents`) marks it. The roster also shows each agent's state, provider and model.
- Settings > Team: universal memories (up to 50) that every agent reads, and universal skills (up
  to 30) that every agent gets installed.
- A routine named "Check-in …" is skipped while the owner chatted in the last 20 minutes and runs at
  most 6 times a day.
- After a restart, interrupted routine work resumes at most twice, and work that waited for an
  approval does not resume.

### Removed

- The mobile app, the browser extension, the web client, the account service and the chat-app
  bridges (Slack, Discord, Telegram, WhatsApp).
