# Privacy

Marion Agent is a personal desktop app for one owner on one Mac. It is local-first, but it is not
offline-only.

## Data that stays on the Mac

Agents, their workspaces, memories, skills, conversations, attachments, routines, workflows, browser
data, the vault, settings and logs stay on the Mac that runs Marion Agent. The local SQLite database
is the source of truth.

On macOS, Marion Agent encrypts saved secrets with a local key in `secret-storage.key` in the app's
user data folder. The folder is private to your account (0700), and key files are readable and
writable only by you (0600). Anyone who can read a copy of both the key and the encrypted data
can recover those secrets. Protect copies and backups of the folder as you would the original.

Local ad-hoc builds keep new browser cookies in plaintext. They do not use the Mac Keychain for
new secrets. During an upgrade, Marion Agent may ask to read the old Keychain item. It saves
the key for older data in `legacy-safe-storage.key` and moves browser cookies into plaintext in
the profile's cookie databases. Treat these cookies as sign-in credentials. If you decline, existing
encrypted cookies stay in place and Marion Agent can ask again at a later launch.

Local diagnostics (logs, the trace file, resource samples and exported diagnostics archives) are files
on the Mac. Marion Agent does not upload them. A diagnostics export goes only where the owner saves it.

Learning keeps its data in `learning.db` on the Mac. When the owner has a local Ollama model that can
make embeddings, Marion Agent sends the text of memories, skills and chat messages to that Ollama
server on the Mac to make meaning vectors, and keeps the vectors in `learning.db`. Text that Marion
Agent redacts is never embedded or stored. Marion Agent never downloads an embedding model, never
sends this text to a cloud service, an Ollama cloud model or an Ollama server on another computer, and
does not use a model while the memory guard holds local work.
With no such model, search uses words only.

At first, an agent searches only its own chats. Two Learning switches are off by default: with "Search
channel chats" on, an agent also finds messages of the channels that it is a member of (isolated
channels stay out). With "Search the chats of other agents" on, an agent also finds the owner's direct
chats with other agents. Private chats, deleted messages and deleted channels never show.

"Teach a task" keeps a recording in memory until the owner saves it. A recording never keeps what the
owner types: each typed field becomes an input name. Password, one-time code and card fields are
secret: Marion Agent keeps no value and no length of them, and the owner types the value again at
each run. Page addresses, titles and labels in a recording are redacted. The saved workflow and
skill stay in the local database and the skill folder. The values for a run go only into that run.
On the Linux computer of an agent, each recorded click also keeps the class or title of the active
window and a 16-character hash of a small area round the point, never a picture. In Mac apps, a small
helper runs only while a recording is on. It sees the app, the window title, the Accessibility role,
name and frame of each control that the owner presses, scrolls, app switches, named keys and
shortcuts, and that text was typed in a field with that field's label. It never sees or keeps the
typed characters or the value of a control. A character typed with Option is typing too, so it is
not kept. For a secure field it keeps only that the field is secret. Marion Agent's own windows and
password managers are not recorded. The recording needs Computer Use on for the agent. When the task
runs, Marion Agent reads the value of a field only to check that it is empty, and does not keep it.

Usage > Billing keeps plan names, billing dates, payments with their tax, credit balances and the
costs of the Claude API, the OpenAI API, Modal and Google Colab in `marion-billing-v1.json` on the
Mac. For each billing mail that it reads, it keeps the date, amount, tax, plan and receipt number.
For a mail that it cannot read, it also keeps the sender and the subject. It does not keep the text
of a mail. It reads the plan name in `~/.claude.json` and the unit balances in the log of the Colab
command. When Marion Life is connected, it also keeps the last answer about AI payments: name, plan,
price, dates and changes. Admin keys for the cost reports are encrypted in `marion-billing-keys.json`. No key,
password or sign-in token goes in the billing file. An agent can read billing only when the owner
turns it on for that agent and asks for it in a message.

When the owner connects Gmail, `marion-gmail-v1.json` keeps the addresses and the agents that can
use Gmail, and `marion-gmail-credentials.json` keeps the app passwords, encrypted. Marion Agent does
not keep a copy of the mailbox. Text that an agent reads from a mail stays in its chat.

Stats that the owner imports from the old Marion Agent app (message times, token counts, run
records, agent names and avatars, no message text) stay in the local database. The copy of those
stats goes only to the Downloads folder.

## When the window is closed

On a Mac, the switch "Always run in the background" (Settings > App behavior) is off at first. When
it is on, macOS starts Marion Agent at sign-in with no window, and the app keeps running after you
close its window or press Cmd+Q. It is the same signed app, not a second program, and it opens the
same data. While no window is open, these parts keep working: routines, missions, webhook events
through the relay, the phone page, messaging gateways, the Marion Code server and update checks. They
use the same connections as when a window is open, and nothing new leaves the Mac. To stop all of it,
choose Quit Marion Agent Completely in the Marion Agent menu or in the menu bar. Turn the switch off
to remove the background start from macOS.

## Outbound connections

The following list covers Marion Agent and embedded Marion Code. Which sites receive data depends
on the services you connect and the features you use. A provider's sign-in page, package manager or
download may redirect to its own identity service, package registry or content delivery network.
You can also configure your own servers. Those addresses depend on your settings.

- **Model providers** that the owner connects (for example Anthropic, OpenAI, Google or a custom
  OpenAI-compatible endpoint). Prompts, files and tool results of a turn go to that provider. Each
  provider handles them under its own terms. Sign-in, model requests, model lists and account
  limits can use `api.anthropic.com`, `auth.openai.com`, `api.openai.com`, `chatgpt.com`,
  `accounts.google.com`, `api.githubcopilot.com`, `api.x.ai`, `cli-chat-proxy.grok.com`,
  `auth.kimi.ai`, `api.kimi.ai`, `api.kimi.com`, `opencode.ai`, `api.cline.bot`,
  `api.inceptionlabs.ai`, `app.devin.ai` and the endpoint of the selected model or CLI.
- **Billing** checks run only while the owner has Usage > Billing open, or when the owner asks an
  agent that they allowed. Marion Agent then asks Marion Life (`marionberry.app`) for the AI
  subscriptions and expenses that the owner keeps there, when Marion Life is connected. It sends only
  the key and the name of that request. It also searches the connected Gmail accounts for receipts, and
  asks `api.anthropic.com` and `api.openai.com` for the official cost reports when the owner saved an
  Admin key for them. It does not open the billing pages of a provider. When Modal or Colab is set up
  on the Mac, it runs their own commands to read costs, and those commands contact Modal and Google
  with their own sign-ins. When only `uvx` is installed, it can download the Modal command from
  `pypi.org` and `files.pythonhosted.org`. No prompt, file or chat goes with these checks.
- **Gmail** (`imap.gmail.com`), only after the owner connects an account with an app password in
  Marketplace. Marion Agent opens the mailbox read-only: for billing receipts, and for a search or a
  mail that an allowed agent asks for. An app password can open the full mailbox, and Marion Agent
  has no function that sends, changes or deletes mail. Mail that an agent reads goes to the model
  provider of that agent. The owner can delete the app password in their Google account at any time.
- **Voice** sends recorded or streaming audio to the transcription service you select and text to
  the speech service you select. Marion Agent uses `api.groq.com`, `api.elevenlabs.io` or
  `api.x.ai`. Marion Code can use `api.openai.com`, `api.x.ai`, `api.elevenlabs.io` or
  `openrouter.ai`. The selected service receives its own authorization key and can receive voice
  and model selections. Local speech models download from `huggingface.co` and run on the Mac.
- **GitHub** uses `github.com` and `api.github.com` for sign-in, repository and issue requests,
  commits, pull requests and build status. Skill imports can fetch files from
  `raw.githubusercontent.com`. Git operations use the repository remote you choose.
- **Stripe and Link** are separate connections. When you connect the CRM to `api.stripe.com`,
  it requests customer, product, invoice and subscription records with the supplied key. Link uses
  `login.link.com`, the Link verification page and `api.link.com` for account authorization,
  payment methods, spending requests and approval status.
- **Password manager integrations** use the account or self-hosted server selected in the password
  manager. Installer downloads use `cache.agilebits.com` for 1Password, `github.com` for Bitwarden
  and `proton.me` for Proton Pass. The 1Password download page is on `1password.com`.
- **Pages that agents open** in the built-in browser, and sites that the owner opens.
- **MCP servers that the owner adds**, such as Composio, and the sign-in pages of those servers. An
  MCP sign-in returns to a loopback address on the Mac (`http://127.0.0.1`) or to the app's own link;
  no relay service is used. Composio (an `https://…composio.dev` address that the owner pastes in
  Settings > Connections) gets the tool calls of the agents that use it and the Composio API key.
  Built-in destinations include `mcp.canva.com`, `mcp.linear.app`, `mcp.notion.com`, `mcp.figma.com`,
  `mcp.sentry.dev` and `mcp.stripe.com`. The [catalog of optional apps](src/renderer/src/features/settings/marketplace-plugin-catalog.ts)
  lists the remaining preset server addresses by app. A local MCP command can also contact the
  services it implements.
- **Marion Life** (`https://marionberry.app/api/mcp`), only after the owner pastes a Marion Life key in
  Settings > Connections. The key is kept encrypted and goes only to that address. Agents that may use
  it send their planner tool calls (tasks, projects, events). Only when the owner also turns on
  Session sync (off by default), Marion Agent sends a short record of each finished Claude session
  (title, a summary of the reply, the request, status, times, model, agent name and folder) and a copy
  of each deleted agent (profile, memories, routines and the latest messages of its chat). It never
  sends raw audio, keystrokes or attachment files. A heartbeat (time, app version and counts only)
  is prepared but stays off: Marion Life has no receiver for it yet.
- **Coding CLIs on the Mac** (Claude Code, Codex, Gemini) that an agent starts with `ask_coder`, and
  the Claude CLI for a cloud session (`start_cloud_session`). Each CLI sends the prompt and the
  files of the folder it works in to its own provider, under that provider's terms.
- **Linux computers of agents**, only for agents whose owner turned one on. Building the image
  (Settings > Linux computers) downloads the Debian base image from Docker Hub and packages from the
  Debian mirrors. Each computer can reach the internet like a browser; the pages and services that
  an agent opens there get what the agent sends. Its disk stays in Docker on the Mac. It gets no key
  or setting of the Mac, and it sees only its own shared folder.
- **Provider CLI and package downloads** from the provider's own release source, when the owner
  installs or updates a provider. Release checks and downloads use `github.com`, `api.github.com`,
  `raw.githubusercontent.com`, `registry.npmjs.org`, `downloads.claude.ai`, `releases.openai.com`,
  `api.meta.ai`, `lookaside.facebook.com`, `static.devin.ai`, `antigravity.google`,
  `antigravity-cli-auto-updater-974169037036.us-central1.run.app` and `storage.googleapis.com`.
  Browsing the ACP registry uses `cdn.agentclientprotocol.com`. Installing a registry entry
  downloads its selected package from the publisher's address.
- **Video reading and browser previews** can download yt-dlp from GitHub and a headless Chrome
  build from `storage.googleapis.com`. The source site and its media hosts receive the video or
  page request. The preview can load resources the page references.
- **Your other computers for bots**, only after you add one in Settings > Computers. The Mac connects to it
  with your own SSH settings. Bots that you move there, a safety copy of each one, your messages, files,
  profile and settings go through this connection. To set the computer up, the Mac downloads the Linux
  build of Electron from `github.com`, and Linux can download missing system packages from its own package
  servers. That computer then makes the same connections as this app for its bots. Its phone page is
  reachable only in your own Tailscale network.
- **Remote development** connects to the team server, SSH host, service or relay you select.
  Marion Code connection checks can query `1.1.1.1` for the selected host's DNS records.
  Device sessions with Expo can use `api.expo.dev`. Hosted approval pages use the configured
  service or `app.t3.codes` and `nightly.app.t3.codes` where available.
- **The webhook relay that the owner runs**, only after the owner adds its URL and token in
  Settings > Connections > Webhook relay. It is the owner's own Cloudflare Worker or server (see
  `relay/` and [docs/webhooks.md](docs/webhooks.md)), not a service of Marion Agent. Marion Agent
  keeps one connection to it and sends the relay token and the route IDs of its webhook routines.
  Webhook requests from senders pass through it to the Mac: their headers, signature and body. The
  relay does not store bodies, does not get the signing secrets, and answers for the Mac. The token
  is kept encrypted on the Mac.
- **Messaging apps that the owner turns on** in Settings > Connections > Messaging apps. All are off
  at first. Each one connects only after the owner turns it on and saves its token or password. The
  tokens and the mail password are kept encrypted on the Mac. They never go into the database, the
  logs or an export. Marion Agent sends each app's token only to that app's own host:
  - **Telegram**: `api.telegram.org`. Marion Agent asks for new messages and sends the answers.
  - **Slack**: `slack.com` and the Socket Mode address that Slack gives (`wss://…slack.com`).
    Marion Agent confirms each event and sends the answers with `chat.postMessage`.
  - **Discord**: `discord.com` and the gateway address that Discord gives (`wss://…discord.gg`).
    Marion Agent sends the answers to the same channel.
  - **Mail**: only the IMAP server that the owner types, over TLS. Marion Agent reads new mail of one
    mailbox. It does not send mail.
  - **iMessage**: no outside host. Marion Agent reads `~/Library/Messages/chat.db` on the Mac, read
    only, and only while iMessage is on here. Messages on the Mac sends the answers.

  Only messages from senders that the owner allows start a turn. A mail also needs a passing DMARC,
  DKIM or SPF result from the owner's own mail server. The agent's answer to such a message goes back
  to the same chat, so that app's service gets the answer text. Marion Agent sends no answer to other
  senders, and it keeps only a short "blocked" line (name, ID, count, reason) for them.

  The model provider of the agent gets the outside text, the agent's name, title and role, and the
  earlier messages of that same chat. It gets no memories, other chats, instruction files or
  workspace path from Marion Agent, and no global or folder instruction file (`AGENTS.md`,
  `AGENTS.override.md`, `CLAUDE.md`). Only Codex, Claude and Ollama agents can answer, with their own
  tools (shell, files, web, plugins, hooks, other MCP servers) turned off. Codex outside chats run in a
  separate Codex process whose Codex home is a folder in the app data that only links to the owner's
  Codex sign-in files (`auth.json`, `auth.lock`); Marion Agent copies no token there.
- **The model price list** (`raw.githubusercontent.com` and `api.github.com`, the public LiteLLM
  price file). Marion Code downloads it when it reads usage and its saved copy is more than 24 hours
  old. The request sends no usage, prompt or key. Marion Agent sends no request for prices: it reads
  the copy that Marion Code saved, and uses its own short price list when no copy exists.
- **The app update feed** uses `github.com`, `api.github.com` and GitHub release asset hosts to
  check for and download new versions of Marion Agent.

**Phone access** (Settings > Phone, on by default in the installed app; turn it off there) is not an
outbound connection. It opens a server on `127.0.0.1` only, and asks the owner's Tailscale app to
share it with the owner's own tailnet (`tailscale serve`, never Funnel). Nothing on the public
internet can reach it. Each device must pair once, with the QR code link or with the 8-digit code that
Settings > Phone shows. The 8-digit code works one time, for 10 minutes, and stops after 5 wrong tries.
The pairing secret is kept encrypted on the Mac, and "Unpair all" makes every paired device pair
again. A paired device can chat, respond to approvals and check status. Saving or testing MCP
servers and custom agents, revealing or resetting vault data, and exporting app data require the
desktop app. Files that agents make open
in a sandbox, so they cannot act as the app.

**Marion Code on the iPhone** (Settings > Phone > Marion Code, on by default) uses a second local
server that Tailscale shares on its own HTTPS port. Only a paired device gets through. The key and
cookie of Marion Code stay on the Mac and never go to the phone. The terminal is off on the phone
unless the owner turns it on, because it can run any command on the Mac.

**Phone alerts** go out only through the channels that the owner turns on in Settings >
Notifications > Urgent alerts:

- **Web Push**: the Mac sends each alert, encrypted for the paired iPhone (RFC 8291), to the push
  service of that iPhone's browser (Apple for Safari, `web.push.apple.com`; other browsers use their
  maker's service). Allowed hosts are `push.apple.com` and its subdomains, `fcm.googleapis.com`,
  `updates.push.services.mozilla.com` and subdomains of `notify.windows.com`.
  The push service sees only an encrypted payload, the time and the device address;
  it cannot read the alert. The keys stay on the Mac (encrypted) and on the iPhone.
- **ntfy**: the alert goes to the ntfy server and topic that the owner types (for example the owner's
  own server, or `ntfy.sh`). That server can read the alert text. With the ntfy "Show details" switch
  off, it gets only a general line for the kind of alert. An optional ntfy token is kept encrypted on
  the Mac and goes only to that server.
- **iMessage**: Messages on this Mac sends the alert to the phone number or email that the owner types,
  through Apple's iMessage service. A test never sends an iMessage by itself; the owner presses "Send
  test alert".

With "Show details" off, an alert has only a general line for its kind (for example, a card needs
you). With it on, an alert has the card title and a short part of its text.

Pictures in chats follow the same list: a picture or a site icon in an agent's reply loads from the
page that the agent cites, only when remote content is on. The Marketplace loads no remote icons:
catalog apps and skills show a neutral icon, and the online Agents and Skills catalogs are off.

## No telemetry

Marion Agent sends no product analytics, error reports, crash reports or usage data to any service.
It does not send data to Marion Agent services. Crash dumps stay on the Mac.
