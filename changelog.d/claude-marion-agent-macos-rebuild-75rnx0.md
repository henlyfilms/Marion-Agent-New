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
- Cmd+Shift+S, or + > Recent screenshots, opens a picker with the 3 newest screenshots from the
  macOS screenshot folder. Keys 1, 2 and 3 attach one; "Browse all" shows up to 60. Files larger than
  40 MB and files outside the folder are not shown.
- Dictation stays with the chat where it started, also when you switch chats or open a channel
  while it records or transcribes.
- When a transcription fails, the recording is kept in memory only, with Retry and Discard. Retry
  is hidden when the same recording cannot succeed. Microphone, voice model, no speech and engine
  errors say what to do.

- Settings > Connections connects Marion Life with a key that stays encrypted on the Mac. Its
  planner tools come to agents as the MCP server `marion_life`; block an agent in its MCP access.
  Test checks the key. When a planner change has no clear answer, agents check before they try again.
- Session sync (off by default) sends finished Claude sessions and deleted agents to Marion Life
  through a local outbox: at most 20 records and 60 KB per call, retries after 30 seconds and up to
  60 minutes, and every 30 minutes while Marion Life does not have the tool yet.
- Settings > Connections adds Composio as an MCP server. Composio read tools run; write tools and
  calls that Marion Agent cannot read ask the owner first. Agents can ask the owner to connect an
  app with `request_app_connection`.
- `ask_coder` lets an agent ask Claude Code, Codex or Gemini to work in one of its folders. It uses
  only the provider asked for, needs approval for the first run in each folder unless the agent has
  full access, and sends its answer back to the chat as a coder report.
- `start_cloud_session` starts a Claude cloud session from a clone, after the owner approves, and
  shows the session link.
- When the Mac goes offline or wakes from a long sleep, one notice shows for that outage, and one
  more when work continues.

### Removed

- The mobile app, the browser extension, the web client, the account service and the chat-app
  bridges (Slack, Discord, Telegram, WhatsApp).
