# Changelog

All notable changes to Marion Agent are recorded here. The project follows
[Semantic Versioning](https://semver.org/). Notes for the next release are in
[`changelog.d/`](changelog.d/README.md).

## [Unreleased]

## [0.81.1] - 2026-11-29

### Added

- New versions ship as GitHub Releases. Select Check for updates in Settings › Updates or in the
  app menu, then Download and Restart to update. You do not need the terminal to update.

### Changed

- The app is now Marion Agent, a personal app for one owner on macOS.
- Internal names now say Marion: the `@marion/*` packages, the `marion` agent tools, the
  `MARION_*` environment variables and the `marion.db` database file.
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
- An agent can have its own Linux computer (off by default; agent settings > Linux computer): a
  Debian desktop with XFCE, Chromium and a terminal in Docker Desktop or Colima. Tools:
  `computer_screenshot`, `computer_click`, `computer_type`, `computer_key`, `computer_scroll`,
  `computer_drag`, `open_browser` and `computer_shell` (1 to 290 seconds, background jobs). Each
  computer has its own disk, network and limits (2 CPUs, 2 GB), no privileged mode and no access to
  the Mac except its shared folder. A push, deploy, send or deletion in it asks the owner first.
- A Linux computer sleeps after 20 minutes without use unless it is always on, starts again at the
  next tool call, and stops when Marion Agent quits. The agent settings show a live view, and the
  owner can take control. Settings > Linux computers shows the Docker status, builds the image and
  deletes the disks of deleted agents after a confirmation.
- Settings: the Models, Team and Connections tabs open again when you click them.
- Settings > Import imports a Marion Agent bots export (.md): agents with their instructions,
  avatars, labels and models, memories, skills, routines, the universal memory and skills, and the
  model defaults. It shows a preview and writes a dry-run report first, and it proposes changes that
  you can turn off: Medium effort, short names, a label from the name, and old routines off. A
  ledger keeps the source ids, so a second import of the same file changes nothing. The import
  works only on this Mac: it reads a file that you choose here.
- Settings > Learning: agents propose memories, lessons and skills from their chats, and you
  approve, edit or reject each one. A fact that you ask an agent to remember is saved at once. Each
  change has a Before and After in History, and Undo restores it, one change or one review at a
  time. Rules about approvals, permissions, effort, the model or secrets are locked: learning never
  changes them. A review runs when the agent is idle for 10 minutes after 3 of your messages, after
  a correction, after a result that you accept, or after the same failure twice. It is one short
  call on the agent's own provider, at most 24 a day. The sidebar shows a Learning row in "Needs
  you" with the count. A weekly cleanup (off by default) proposes merges, team facts and the
  removal of expired facts. Learning works only on this Mac.
- Every agent shows a Marion berry with glow: in the sidebar, the chat header, the empty chat and
  the new agent form. A new agent keeps the berry that the form showed. Agents from older versions
  show a berry that comes from their id. "Use plush" is gone.
- A new agent follows the default model and effort when you do not change the model in the form.
- Marion default models show their names (Gemini 4 Neon, GPT 6.2 Sol, Claude Opus 5.5, Claude Sonnet
  5.5) also when the provider is not installed.
- Settings: "Local server settings" is now "Agents and data" under This computer. Text about
  servers, members, phones, the browser extension and the web client is gone. Notifications show
  "All agents" and no mute menu. The server menu is gone from the rail and the sidebar.
- `ask_coder` resolves real paths and refuses a symlink that leads outside your folders.
- A cloud session (`claude --cloud`) ends its process group after the link shows.
- A lead agent's change to channel tasks no longer stops a turn that waits for your approval.
- Webhook routines get their URL from your own webhook relay (a Cloudflare Worker or a Bun server in
  `relay/`). Add it in Settings > Connections > Webhook relay. The relay accepts the Marion format
  (`X-Marion-*` headers), Standard Webhooks and GitHub (`X-Hub-Signature-256`). Without a relay, the
  routine editor says where to add one.
- Settings > Notifications shows "This Mac" instead of "All my devices".
- The app icon, the Dock icon, the menu bar icon and the logo in the app are now the Marion berry
  on a dark tile. Marionberry (purple) is the new default logo color. A saved logo color stays.
- While an agent works, its berry avatar comes alive: an aura in the agent's colors moves around it,
  the berry bobs and its eyes look around. Each agent gets its own aura style. Reduced motion and the
  ambient motion setting stop it.
- The loading screen, the loaders, the server logos and the start recovery window show Marion
  berries instead of the old plush bots.
- Agent settings no longer show the old plush shape and eye pickers. Use the berry shapes and the
  color picker.
- Release builds are signed with one stable certificate, so an update keeps the Microphone, Screen
  Recording and other macOS permissions. **Install this version from its DMG one time. Later
  versions install from the Update button.**

### Removed

- The "Your agents, in Chrome" card in the sidebar.
- The mobile app, the browser extension, the web client, the account service and the chat-app
  bridges (Slack, Discord, Telegram, WhatsApp).
- Remote icons in the Marketplace (they now show a neutral icon), the X app, agent publishing, and
  the last links to the upstream website.
- The Agents tab of the Marketplace, the online skill catalog, and shared agent links. The Skills
  tab shows the skills of your agents, skills from a GitHub link, and new skills that you make.

### Fixed

- The app no longer stops on "Loading Marion Agent" at start.
- The new agent form shows the effort that the agent gets (Medium).
- Window titles, MCP sign-in pages and macOS permission help say Marion Agent.

## [0.81.0] - 2026-11-27

### Added

- Marion Agent starts from OpenBot 0.81.0. The git history of this repository keeps the earlier
  release notes.
