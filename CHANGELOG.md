# Changelog

All notable changes to Marion Agent are recorded here. The project follows
[Semantic Versioning](https://semver.org/). Notes for the next release are in
[`changelog.d/`](changelog.d/README.md).

## [Unreleased]

## [0.91.2] - 2026-12-24

### Added

- Edit or delete a payment from Marion Life in Billing. The change is only in Marion Agent and stays after
  the next read.

### Fixed

- Count only the payment of an upgrade when it comes within 3 days of the old renewal, not the old price too.

## [0.91.1] - 2026-12-23

### Added

- See in Billing when a payment can be missing: a plan that costs more than the price in Marion Life, or
  an entry in Marion Life without payment dates. Add the payment from there.

### Fixed

- Count a plan one time when it is in Tracking and in Accounting of Marion Life with different prices.
- Do not show the old price of Marion Life for a new, more expensive plan.

## [0.91.0] - 2026-12-23

### Added

- See what you paid for Claude, ChatGPT and Gemini this month, this year and in total from the
  subscriptions and expenses that you keep in Marion Life. You do not need Gmail for this.
- Type `/billing claude`, `/billing chatgpt` or `/billing gemini` in a chat to see the payment history
  of that account.
- Filter the payments in Billing by account and see the sums of that account.
- See in Billing how much API use this Mac had this month, at API prices.

### Changed

- Gmail is now optional in Billing. Marion Life comes first.

## [0.90.2] - 2026-12-23

### Changed

- Show in Billing how much you used a plan since the first day of the month when its billing date is not known. Before,
  the row showed no use, which was always so for Google AI.

### Fixed

- Show the plan usage of Gemini again in the Overview and in Limits. Before, Gemini disappeared from Usage when Google's
  service did not answer one time, and it could stay away until you started Marion Agent again.
- Read the plan usage of Gemini again in Marion Code when Google's service hangs. Before, one failed try left the row
  empty.
- Read the limits of Gemini at once when you press refresh after a failed read. Before, the button did nothing for up to
  an hour.

## [0.90.1] - 2026-12-23

### Fixed

- Start Gemini and its chats again after 3 seconds when Google's service hangs. Before, they could wait a
  minute or more. Marion Agent stops the try that hangs and starts a new one, up to five times.
- Send a message after 5 seconds at most when a provider is slow to tell how much of your plan is used.
  Before, the message could wait up to 30 seconds.

## [0.90.0] - 2026-12-23

### Added

- A bot on another computer can ask to run one command on your Mac. A card shows the full command, the
  folder and the reason, and you choose "Allow once" or "Do not allow". While the Mac is closed, the
  request waits. The bot gets the result as a message in its chat.
- Settings > Computers has "Steps that need this Mac" for each computer. Choose "Do without" if its bots
  must never ask for the Mac.
- A whole bot can live on another computer, such as a laptop that is always on. Right-click a bot, choose
  "Runs on", and pick the computer. Its chats, memory, files, routines and waiting messages go along, and
  it keeps working while the Mac is closed.
- The Mac keeps a safety copy of each bot on another computer, refreshed after each answer. If that computer
  is off or lost its data, you can start the bot from the copy on the Mac.
- A message to a computer that is off waits on the Mac and goes out once, in order, when it is back.
- The iPhone can connect straight to the other computer. Settings > Computers shows its code.
- Your profile, look, language and model defaults stay the same on every computer. Full access and the
  memories and skills for all bots are set on the Mac and go to the other computers.
- Another computer gets a new version of Marion Agent only when its bots are not working.

### Fixed

- New messages show at the end of the chat after the computer clock was ahead.
- Links to files in a workspace open after the bot has moved to another computer.

## [0.89.0] - 2026-12-23

### Added

- Run Marion Code chats on another computer. Add the computer in Marion Code, Settings,
  Environments. Marion Agent puts its own server there through SSH and keeps it up to date.
  **The computer needs Linux (on Windows: Ubuntu in WSL with systemd), a current Node.js 22 or 24 and
  an SSH key from your Mac.** If something is missing, Marion Code says what to do.
- Sign in to Claude and Codex on that computer with one click. Your browser opens, you approve, and
  there is no code to copy.
- Move a chat to another computer and back between two replies. Pick the computer under the message box. The
  messages, project files, uncommitted changes, attachments and the memory of Claude or Codex go along.
  Files with passwords and files that Git ignores stay. Marion Code lists what stays behind.
- Start a new chat on another computer. Pick it under the message box, also when the project is only on
  your Mac. Your current files go along.
- Let a chat on another computer ask for a step that only works on a Mac. You see the full command in the
  chat, and it runs on your Mac only after you click "Allow once".
- Write a reply while the other computer is off. It waits on your Mac, also after a restart, and goes out
  once when the computer is back and Marion Code is open. You can edit or remove the last one that waits.
- Update the other computer without risk to your chats. Marion Code copies them first, and goes back to the
  version before if the new one does not start.

### Changed

- A chat that comes back from another computer cannot get more permissions than it had on your Mac. New
  settings, skills and commands for AI tools, such as `.claude/` and `.mcp.json`, are kept apart, and Marion Code
  tells you where they are.
- Going back to an older state of a chat now keeps files that can hold passwords, such as `.env`. Before, it
  could delete them or change them back.
- Before you go back to an older version of Marion Agent, move all chats back to your Mac. **Version 0.88 cannot
  reach chats on another computer, and it cannot open a chat that asked for a step on your Mac.**

## [0.88.1] - 2026-12-23

### Added

- Ask a bot to check your billing or your mail. A bot without access shows a card, and only you can
  answer it, also with Full access.
- Ask a bot what is not connected in Billing. It names the missing accounts and keys, and shows a card
  that opens Billing.

## [0.88.0] - 2026-12-22

### Added

- Connect your Gmail accounts in Marketplace. Choose which bots can search and read your mail. Marion
  Agent cannot send, change or delete mail.
- Read your receipts from Gmail in Usage, Billing: the exact amount, tax, plan and date of each
  payment to Claude, ChatGPT, Google AI, Modal and Colab.
- See the API credits of Claude, OpenAI and Gemini: bought, used and left, for each provider and in
  total.
- Save an Admin key for Claude or OpenAI to read the official cost report.
- See when a plan starts, changes, renews or ends, and when your API credits are low.
- Let the bots that you choose update and read your billing when you ask them.

### Changed

- Update billing only while you look at the Billing page. Before, Marion Agent also checked every six
  hours.

### Fixed

- Show only exact figures in Billing. Before, list prices without tax showed as estimates.
- Stop the check that read ChatGPT billing dates from an address that OpenAI does not document.

## [0.87.0] - 2026-12-22

### Added

- See every chat of the Claude, ChatGPT and Antigravity apps on this Mac in the Marion Code sidebar, with
  archived chats and helper chats. Rename, archive or delete them there; the other app does not change.
- Show or hide desktop app threads and terminal threads in the new sort menu of the sidebar, and put them
  in the thread list or in their own group.
- See who uses a chat of the Claude or ChatGPT app. While the other app has the chat, your reply waits in
  the queue. **Make a copy** continues in a separate chat, and **Take over** closes the chat in Claude.
- Pause and resume the messages that wait for a bot. **Send now** sends one of them and keeps the others
  paused. The pause stays after a restart.
- Add an answer of a side chat (`/btw`) to your message with **Use in message**.

### Changed

- Reply to a Claude or ChatGPT session in the same chat. Before, each reply made a new chat. A reply starts
  only when no other app uses the chat, so no message gets lost. Antigravity chats still continue in a
  copy, because Antigravity loses messages when two apps write to one chat.
- New chats and bots use Claude Opus 5.6 and GPT-6.3 Astra with Medium effort by default. Your own choices
  stay.
- Use `/btw` in side threads and with several lines. Muse, Hermes and custom agents cannot answer a side
  question, because their tools cannot be turned off. The app now says so.

### Fixed

- Keep the Marion Code settings and unsent drafts of the desktop window after a restart. Before, each start
  of Marion Agent used a new local address, so they were lost.

## [0.86.0] - 2026-12-22

### Added

- See what you pay in Usage, Billing: this month, this year, in total, and the next payment.
- See the plan, price and billing date of Claude, ChatGPT and Google AI. Marion Agent reads what each
  account gives and marks a date or price as an estimate when it is not from the account.
- See the use and cost of Modal and the units of Google Colab, by month.
- Keep a payment history. Confirm an estimate, add a payment or a refund, or paste the list of invoices
  from a billing page.

### Fixed

- Keep the form for a new agent when you press Escape in Settings or in a window above it. Before,
  Escape discarded the form.
- Show the chat when you open a notification while Marion Code is open. Before, Marion Code stayed
  on top.
- Show the chat on a narrow window when you open a notification, a search result or a new channel.
  Before, the chat list stayed on the screen.
- Ask before Escape or a close button discards an unsaved routine or mission in the side panel.
- Ask before you close a recorded task that is not saved. Before, one click outside or Escape
  deleted the recording.
- Keep the text and files that you did not send in Tasks, and the replies in Sessions, when you go
  to another page.
- Show unread messages of channels in the Simple sidebar, also on pinned channels and closed
  folders.
- Stay on your page when a reply to a session finishes after you left that session.
- Reply to more than one session at the same time. Before, one reply locked all the others.
- Close only the text actions with Escape when text is selected. Before, the side panel closed too.
- Keep an unsaved routine, mission or instructions text when you open another tab or another bot.
  The text is there when you come back, with a note that it is not saved. A note also tells you when
  the saved copy changed in the meantime.
- Ask before you discard typed text in the instructions of a bot.
- Open the app when the download of the free model works on the second try. Before, the first screen
  stayed open.
- Show a message with Try again when the CRM cannot load. Before, the CRM looked empty.
- Accept amounts with a thousands separator in the CRM, for example 1,200, and show a message when
  an amount is not valid.
- Show the new version and runs of a workflow after a bot changes it.
- Show a message with Try again when a part of Settings cannot load. Before, the Connections tab
  stayed empty.
- Show the missions when you open a mission link while the routines are open.
- Open a narrow Simple window on the chat list when no chat is waiting to open.
- Keep a copy of a settings file that cannot be read, beside the original with `.unreadable` in its
  name. Before, the next change replaced the file and its content was lost.
- Disconnect each phone at once when you reset the pairing. Before, a phone could still send requests
  for up to 30 seconds.
- Stop the recording of clicks and keys on the Mac when you stop a lesson before it is ready. Before,
  the recording could continue and add steps to the next lesson.
- Try the webhook relay again when it connects but does not answer. Before, it stayed on Connecting.
- Write a fatal error of a helper process to the log. Before, it could show an error window.
- Wait for an update that macOS still installs when you open Marion Agent. Before, the old version
  could start in the middle of the update.
- Give Computer Use the correct name of the app for its permission check.
- Keep a recorded task that has a very long scroll, more than 40 fields, more than 20 tabs or a
  control without a name. A step that cannot be recorded shows in the list. Before, the full recording
  was lost.
- Keep a mission in the list when the reason that it is blocked is very long. Before, it disappeared.
- Open the Learning settings when more than 50 skill changes wait for you, or when a skill is very
  long. The oldest 50 changes show first, and the next ones show after you decide.
- Open Marion Agent again when the install of a local build fails after it closed the app. The new
  copy is now complete before the app closes.
- Use the exact text of a file when a local Ollama model edits it. Before, an edit could damage a file
  that is not UTF-8 text.
- Keep your full request when a long chat with a local Ollama model is shortened. Before, a message
  that you sent during the answer could replace it.
- Keep the message that you sent when a local Ollama model cannot start its answer.
- Keep the model of a local Ollama chat after a restart.
- Read a Claude or ChatGPT session that is still in use. Before, Marion Code could show it as missing.
- Continue the correct session of the Claude and ChatGPT apps when that session used subagents.
- Keep the providers that you switched off in Marion Agent off from the first second after a start of
  Marion Code.
- Open an archived chat again from the session that it continues.
- Keep the line endings of a file when a local Ollama model edits or writes it. Before, a file with
  Windows line endings could get mixed line endings.
- Queue a message that you send while a local Ollama model makes the chat shorter. Before, the message
  got no answer.
- Keep the history of a local Ollama chat when you change to a model that cannot read images. Before,
  old images still counted, and the history could get shorter too early.
- Show Claude on Google Vertex AI, Microsoft Foundry and other clouds as paid per use. Before, this use
  counted as a subscription.
- Try a message from a phone app again when it cannot reach the bot. After the last try, the sender is
  told. Before, the message was lost.
- Read a new mail that arrives while another one is read. Before, it waited for the next mail.
- Continue when the Messages app locks its database for a moment.
- Start no answer when somebody sends a reaction in iMessage.
- Connect to Slack and mail again when the connection stops without a signal.
- Run one connection for each messaging app after quick restarts. Before, two could answer the same
  message.
- Search all messages of a channel. Before, only the newest 400 were added at one time and the
  others could be missed.
- Keep the plan limit of a mission correct when the account or provider changes.
- End a workflow step that waited for an approval when Marion Agent was closed. Before, the run stayed
  open and could not be approved.
- Show the name of the mail sign-in server in the log. Before, it was hidden as if it were a password.
- Keep the Discord connection open while a message waits for a bot. Before, Discord could close it.
- Tell the sender at once when the bot has too many open chats. Before, Marion Agent tried again some
  times first.
- Send a workflow message that is ready while Marion Agent starts. Before, the step could fail because
  the messaging app was not connected yet.
- Keep a workflow approval that is asked at the moment of a check. Before, the step could fail.
- Continue the search by meaning after a text that the local model cannot read. Before, the texts after
  it were not added.
- Do not count the plan use of a mission two times when a reading is a little lower or is for a
  different time window.
- Send no workflow message after you stop the run while a messaging app connects.
- Show API spend and subscription value for all earlier use. Before, both showed $0 because the use
  had no label for how it was paid.
- Count the cost of Builder runs in Stats.
- Show the details of a model in Usage on a solid background. Before, the page behind it was visible
  through the window.
- Keep the dates of a payment plan when you split or move a payment. Before, a month could be missed or
  added two times.
- Add the next payment of a plan when you delete its only open payment. Before, the plan stopped.
- Add the next payment when you give an ended plan a later end date.
- Keep the open bills of the months before the end when you end a plan. Before, a moved or split bill
  could be deleted.
- Add the next payment when you change a plan that was paid once to a repeating plan.

### Security

- Refuse phone requests with an address that cannot be read. Before, a phone that was not paired could
  cause an error in Marion Agent with such a request.
- Keep the private addresses of Marion Code closed to the phone in each spelling, also with capital
  letters or encoded characters.
- Send a saved secret of an MCP server only to the address that it was saved for. When you change the
  address, the form asks for the secret again. Before, the new address got the old secret.

## [0.85.0] - 2026-12-22

### Added

- Read a session from Claude, Claude Code, ChatGPT, Codex or Antigravity in full, with its plans,
  tool steps, files and answers. Before, you saw one block of plain text.
- Restore a deleted channel with the button in its chat or in the list of deleted channels in the
  sidebar. Before, Simple mode had no list of deleted channels.
- Find a model in every provider when you search the model list. Press Enter to pick the first one.

### Changed

- Continue a session of another app in Marion Code. Your reply opens a chat there with the full
  history, and the original session does not change. You do not turn on replies first.
- Show the real logos of Qwen and Muse, and readable names for local models, such as Qwen3.5 9B, in
  Marion Agent and Marion Code.
- Start each dialog and model list with the cursor in its first field.
- Use one text size in all fields and small buttons, and one edge for page titles, labels and status
  text.
- Move the chat, the sidebar and the side panel together at one speed. Before, a side panel that
  opened in a narrow window moved the chat twice.
- Glide to a message or a quote in an open chat. A mouse wheel also glides over a row of tabs.
- Open and close the side panel at once when the Mac reduces motion.

### Fixed

- Name a local model in the memory bar only when Marion Agent or Marion Code uses it. Before, the bar
  blamed Marion Agent for a model that another app had loaded.
- Send a reply to a session one time when the connection stops. Before, the message could arrive
  twice.
- Keep the window in place when a hidden screen gets the focus. Before, the full window could move
  some pixels to the side.
- Keep Settings, Refresh and the prices on the screen in the smallest window. Before, the edge cut
  them off.
- Show an error under a field in red in the settings of an agent. Before, it had the gray color of a
  label.
- Fill the Cost by type bar when the total is less than $1. Before, the bar was a few dots.
- Click a button next to an open label. Before, the label could block the click.
- Keep the default provider that you choose. Before, a new custom endpoint replaced it.
- Let a ChatGPT agent with limited folders write when a link leads to one of its folders. Before, the
  newest Codex refused every command of that agent.
- Keep the messages still when you switch from one bot to another. Before, rows moved up and down
  for about a second.
- Open and close the sidebar in one move. Before, the chat moved past its place and came back.
- Maximize and restore the side panel in one smooth move, in chats and in channels.
- Hide the whole chat behind a maximized side panel. Before, the name of the bot and the panel
  button stayed on top.
- Show the maximize, restore and add buttons again when a wide side panel has room for them.
  Before, they stayed in the menu.
- Slide the side panel away when you press Escape. Before, it disappeared at once.
- Fold the sidebar in Advanced mode when the side panel leaves too little room for the chat. Before,
  the chat was a thin strip in a window of half the screen.

## [0.84.2] - 2026-12-21

### Fixed

- Count each vote in a Marion Code council, and say that the members agree when all recommend the same option. Before, the result could leave out a vote or call the council split.

## [0.84.1] - 2026-12-21

### Fixed

- Remove the empty space at the bottom of Settings after a connection error clears. Before, the space for the message stayed.

## [0.84.0] - 2026-12-21

### Added

- See the sessions of your other apps in Marion. Sessions has a new Desktop apps view with the live sessions of Claude, Claude Code, ChatGPT, Codex and Antigravity, also from the terminal. Marion Code has the same view in its sidebar.
- Reply to those sessions from Marion. The answer continues in the same session, and you can queue a message or stop the work. Claude needs one switch, "Turn on replies", for sessions that are open in its app.
- Ask a council with `/council` and a question. Claude, ChatGPT and Gemini answer, vote on each other's answers and give you one recommendation. It works in Marion Agent and in Marion Code.
- Use four more commands in both apps: `/second` asks another provider to check an answer, `/plan` gives steps and risks before work starts, `/recap` shows what is done and what is open, and `/check` reviews the last work and fixes its mistakes.

### Changed

- Show the Gemini logo in its four colors, and the Claude logo in its color in Stats.
- Show the names of all Claude, GPT and Gemini models in the same style. Before, some models showed their raw id.

### Fixed

- Show the Back and Forward buttons on Workflows, Sessions, Usage, Stats, Library, Marketplace and Settings. Before, the page covered them, but a click still worked.
- Count only the sessions that work now as running. Before, each open chat counted.
- Clear the number on a bot in Simple mode when you read its chat. Before, new answers in its tasks kept the number there. A dot on Tasks now shows those answers.

## [0.83.2] - 2026-12-20

### Fixed

- Keep an immediate Builder follow-up in the same thread. Marion now saves the thread before it reports that the run is complete.
- Keep the Sessions filters readable on the phone. The Cloud tab stays clear, and the filters fit small screens when several session counts are visible.

## [0.83.1] - 2026-12-20

### Fixed

- Make the text selection toolbar clearer in chat. “Describe edits” is centered, all actions fit on narrow screens and Tab goes straight to Send while you type.
- Make quoted replies and inline code easier to read. Solid chat bubbles now choose light or dark text for the background and keep your custom text color if you set one.
- Keep quotes and activity in the right chat when switching computers. File links now follow late attachments, name changes and shared folders.
- Open links from the Links menu in expanded HTML previews, even when the browser blocks clicks inside a preview.
- Keep chat from jumping up as a reply grows. Attachment cards show more of each file name, and you can hover over a shortened skill description to read it in full.
- Save slider changes when you release the pointer. Dragging and keyboard controls also work in voice and video players.
- Keep keyboard focus in the screenshot picker after you grant access. The update notification now has a visible close button.
- Open Usage on Overview in both apps and keep your chart filters. In Marion Agent, switching computers now applies the correct agent filter on the first request.
- Align the sidebar with the Mac window controls. The collapsed toggle now sits below them. The Usage icon, pending task counts and narrow layouts are easier to read.
- Return to chat by clicking the active Usage, Stats, Tasks or Sessions button again. The collapsed sidebar previously showed Settings twice.
- Explain how to add a first project on a paired phone. The old buttons could run only on the computer and were cut off on narrow screens.
- Show Builder replies as they arrive. Some replies appeared only after the turn finished or stopped updating after a reconnect.
- Apply model and provider changes on the next turn. A change during a reply could interrupt the current session.
- Keep paused and stopped missions from restarting when an earlier step finishes. Release stalled turns and background helpers on shutdown.
- Restore manually skipped files in Marion Code projects that use sparse checkout with older Git. If Git cannot verify which files belong in the project, Marion stops before changing files.

### Security

- Keep reporter restrictions and locked learning rules in effect when permissions or roles change.
- Require same-origin phone pairing and keep command setup, vault actions and data exports on the Mac. Large phone attachments now transfer separately from chat.
- Isolate file previews, restrict embedded pages to their assigned local servers and hide secrets in errors sent to the app and phone.
- Restrict access to the local profile, encryption keys and learning database to the Mac account that runs the app.

## [0.83.0] - 2026-12-17

### Added

- A bot can name the earlier Builder run that a follow-up continues when several Builders worked in separate copies of
  one folder.
- Marion Agent removes the separate copy and the branch of a Builder after its work is merged. It keeps every copy with
  work that is not merged or not committed, and every copy with its own files that Git ignores, such as a settings file.
  Folders that a build makes again are removed with a merged copy.
- On a Mac, Settings > App behavior has a new switch, Always run in the background. It is off at
  first. When it is on, Marion Agent starts when you sign in, with no window and no Dock icon.
  Routines, missions, webhooks, messages and the phone page keep working after you close the window
  or press Cmd+Q. To stop all of it, choose Quit Marion Agent Completely (Option-Cmd-Q) in the
  Marion Agent menu or in the menu bar.
- When macOS must allow the background start, Settings says so and has a button that opens Login
  Items.
- With Always run in the background on, a closed window keeps its page for 5 minutes, so it opens
  again at once. After that, Marion Agent frees the page and saves your typed text first. It keeps
  the page while a voice session, dictation or upload runs.
- With Always run in the background on, Quit Marion Agent Completely asks first when bots are working
  and says how many. With no work, it quits at once.
- When the last window of any kind closes (a chat window, the browser window or picture in picture
  too), the Dock icon goes away. A restart brings Marion Agent back with the window or with no
  window, the way it was.
- Messaging apps in Settings > Connections. You can let people that you allow send messages to one agent from Telegram, Slack, Discord, iMessage or mail. Each app is off until you turn it on. Each chat gets its own task, and the answer goes back to the same chat. Mail is read only: the agent does not send mail.
- Only senders that you allow get an answer. Other senders show as "Blocked", with an Allow button.
- A message from outside cannot approve a request or change a setting, and it cannot read your other chats or the memories of the agent.
- In these chats the agent has no shell, files, web, plugins or other tools, also with Full access. Only Codex, Claude and Ollama agents can answer them. When the agent moves to another provider, the app shows "Paused".
- The agent sees only its name, title and role and the messages of that chat. Your memories and other chats stay out of it.
- A Codex agent answers these chats in its own Codex process. Your global AGENTS.md, CLAUDE.md, skills, hooks and MCP servers stay out of them. Your Codex sign-in keeps working there.
- A mail starts a turn only when your mail server confirms the sender (DMARC, DKIM or SPF). Other mail shows as blocked, with the reason.
- A chat (group) that you allow lets each member of that chat write to the agent. Settings says so.
- Workflow outputs for Slack, Discord and Telegram send through these apps. When an app is off, the step shows that it failed and why.
- Only text goes to the agent. Files and pictures from these apps stay in the app.
- Use a running Ollama on this Mac with no setup. Marion Agent finds it and lists its models. An
  endpoint that you saved yourself still comes first.
- Send a message to an agent on Ollama while it works. The agent reads it in the same turn.
- Search by meaning. When you have a local Ollama model that can make embeddings, agents find memories, skills and earlier chats by meaning, not only by words. The text and the vectors stay on this Mac. Marion Agent never downloads a model. With no such model, or when the memory guard holds local work, search uses words only, with no wait and no error.
- In Settings > Learning, "Search channel chats" lets an agent also find messages of the channels that it is a member of. "Search the chats of other agents" lets an agent also find your direct chats with other agents. Both are off at first. Private chats, isolated channels, deleted messages and deleted channels never show. Each result names its source.
- When a newer statement of yours does not agree with an older memory, the newer one stays and learning puts the older one away. Learning never deletes in silence: "Memories that do not agree" in Settings > Learning shows each case, and you can put the older memory back. The check finds clear cases only, so it does not find each disagreement.
- "Suggest changes to your skills" in Settings > Learning (off at first). Learning then shows a change to a skill that you or the team own as a card. Nothing changes until you press Accept. If more turns fail after a change that you accepted, learning undoes it. A change never touches a locked rule.
- Settings has a new switch, Wake this Mac for night routines. It is off at first. It shows if the Mac
  wakes before the next night routine and gives the command that sets the wake time. Marion Agent
  never asks for your Mac password.
- Marion Code opens on a paired iPhone from the same Code button as on the Mac. You can read Builder threads as they
  change, send and steer, answer questions, approve or refuse commands, stop a run and see the changed files.
- Settings > Phone has a switch for Marion Code on the iPhone (on) and for the terminal on the iPhone (off).
- See API spend apart from the value of subscription use in Usage and Stats. Each turn records if it
  ran on an API key, a plan sign-in, or a free or local model.
- Get a cost for OpenRouter, DeepSeek, Inception, Kimi, Mistral, Pi and custom endpoint models when
  the Marion Code price list knows them. A price that you set in Marion Code now counts in Marion
  Agent too.
- **Teach a task** now records all the tabs of the task, the selects, the checkboxes, the scrolls
  and the keys. The bar shows the step count, Pause and Undo last step.
- After you stop, a sheet shows the steps in plain words. You can name the inputs, mark an input as
  secret, delete a step, choose the agent and save.
- A saved task becomes a workflow and a skill. The workflow does the steps again with no model
  call. When a button moved, the agent does that one step, and you can save the new place.
- A run shows a form for the inputs, the progress of each step and the result. A step that sends,
  buys or deletes still asks you first.
- You can also teach a task on the Linux computer of an agent while you have control.
- You can teach a task in Mac apps. A small helper sees which control you press, in which app and
  window, and that you typed in a field. It never keeps what you type, and it does not record
  Marion Agent or password managers. It needs the Accessibility access of Computer Use, and
  Computer Use must be on for the agent. Going back to Marion Agent to press Pause or Stop adds no
  step.
- A task in Mac apps runs through Computer Use, on the same path as the other actions of an
  agent. Each key goes to the app and window of the recording. When the window is
  not clear, or a field already has text, the agent does that one step. A press with no answer is
  never sent again.
- The review sheet has "Ask me before this step" for each press and key.

### Changed

- Codex Builders use the compaction setting of the bot, as Claude Builders do.
- A Builder that continues an earlier thread gets the current tools, folders, and compaction setting of the bot.
- An Ollama Builder works directly with Ollama. It no longer needs OpenCode, and it runs while
  OpenCode is off in Settings. A thread from before starts a new session with its history.
- The Ollama provider in Marion Code has a "Context window" setting. Leave it blank to choose a
  size for the model and the memory of the computer. When the window is full, the history becomes
  shorter. Before, Ollama could cut the start of the history without a message.
- On a Mac, the new switch replaces Launch Marion Agent at login. If that switch was on, it stays
  until you turn on the new one.
- Marion Agent now also stops the shell commands of a Reporter that change a project folder, with
  Claude, Grok, Pi and other providers, and when the project does not use Git. A Reporter can still
  read and run read-only commands.
- Plan usage and the provider settings of a bot show the last values at once, then the new values.
  **Refresh** always waits for new usage.
- **Ask macOS** now also works for an app that is closed. Marion Agent opens the app in the
  background, asks, and closes it again.
- High memory use now holds only new work on local models and Linux computers. Cloud models continue
  unless macOS is almost out of memory.
- Idle Ollama models leave memory after 90 seconds, or sooner when memory is high.
- On battery, the Mac can now sleep while bots work. Turn on Also on battery to keep it awake. The work
  goes on when the Mac wakes.
- When a mission reaches its deadline during a turn, its open questions and approvals close and never
  run. The turn can finish, and the bot then writes one final report.
- A mission card says when the bot could not write its final report.
- In Light and Soft the + button at the top of the sidebar is dark with a light icon, so you can see it at rest and when
  you point at it. Dark does not change.
- On an iPhone, Settings first shows the list of sections. Tap a section to open its page, and tap Back to go to the
  list again.
- Device support in Marion Code needs Node.js on the computer when it runs inside Marion Agent. If
  Node.js is missing, Marion Code says so.
- Managed Codex sign-in in Marion Code says that it is not available inside Marion Agent. Use a
  Codex account that signs in with the Codex CLI.
- Token totals now show Processed tokens, with cache reads, as the main number. Cached and Uncached
  tokens show below it. Marion Code and Marion Agent now count tokens the same way.
- A recording never keeps what you type. Passwords, codes and card numbers are secret, and you
  type them at each run.
- A run now checks that each control has the same name as in the recording. A control with another
  name is never pressed: the agent does that one step.
- A run asks you first before a button that submits a form, a control with no name, an Enter that
  submits, and a label in another language that sends, pays or deletes.
- On the Linux computer, a run checks the window and a small picture hash before each click, and it
  asks you before each step unless you turn that off in the sheet.
- A character typed with Option, or with AltGr, counts as typing and is never kept. In a field,
  Option+Backspace, Command+Backspace and Option+arrow keys are part of the typing, and F1 to F12
  are recorded as keys.
- Arrow keys, shortcuts and other named keys are now recorded. A key that cannot be repeated shows
  in the bar and the sheet, and you cannot save until you delete it.
- The Usage panels of Marion Agent and Marion Code now look the same and use the same names and
  numbers. Each has one top bar: Usage, the environment, the providers, the agent (Marion Agent
  only), the period (Past 24h, 7 days, 30 days, 90 days or 1 year), Overview or Limits, the machine
  meter (Marion Agent only), Refresh and Model prices.
- The top of the panel shows two amounts: **API spend** is the money that you paid for API use, and
  **Subscription value** is what your plan use would cost at API prices. Free use and use with an
  unknown bill show on a quiet line and never count as spend.
- The **No cost estimate** box is gone. When some models have no price, the panel shows the amount
  that it knows and a small info button. The info button gives the share of tokens with no price,
  the model names and a **Set model prices** button. In Marion Agent this button opens the price
  list of Marion Code, also when Marion Code is not running yet.
- A row of plan limits above the overview shows the lowest limit of each provider and its pace.
  Select it to open **Limits**. Limits now shows each provider with its accounts in one bar, the
  even-pace line, Ahead, On pace or Under, the part that refills at the next reset and your reset
  credits. **Use reset credit** asks first, as before.
- The overview now has an **Efficiency** card (cache hit, cache savings, cost per 1 million tokens
  and cost per session), a smooth chart with an hourly view for Past 24h, five token figures
  (Processed, Cached, Uncached, Output and Cache savings), cost by type and tokens by type, and
  breakdown tabs for model, agent, skill and day or hour. Select a model to see its details.
- Marion Code usage has a new **1 year** period. You can give it a shortcut in Settings, Keybindings.
- **Past 24h** in Marion Agent now covers the last 24 hours everywhere: the totals, the providers,
  the models, the agents, the sessions and the models with no price. The hourly chart has one area
  for each provider and follows the provider choice.
- The provider choice also shows on **Limits**. Limits hides only the agent and the period.
- A provider whose use has no known price shows **Unpriced** instead of $0.00.
- Provider icons in the row of plan limits and on Limits are light on dark themes. The reset time
  on a limit bar stays readable next to the even-pace line.
- A provider that you turn off or hide is now gone from every list: plan limits, Usage, Stats,
  backup models, model pickers, setup and Marion Code. Its past use still counts in each total, in
  one row named **Hidden or off providers**.
- Settings now has a **Show** switch for each provider, not only for OpenCode. Your old OpenCode
  choice moves over by itself. A hidden provider stays listed under its **Show** switch, so you can
  show it again.
- Marion Code now turns off the providers that you turn off or hide in Marion Agent, for all their
  accounts, and keeps your other Marion Code settings. A Builder that runs on such a provider
  continues until it ends.
- The provider filter of Marion Code usage now lists only the providers that are on, and the
  providers that you used in the chosen days. The usage access question no longer asks about
  providers that are off or not installed.

### Fixed

- The storage card and the Full access button in the Advanced sidebar are no longer cut at the right edge.
- The profile cards in Settings have room for long numbers and do not leave one card alone on a row in Simple mode.
- The usage chart in Marion Code fills its column and leaves no empty area below it.
- On an iPhone held sideways, Settings shows its list again. The list was squeezed to nothing.
- The "Add to Home Screen" sheet on the iPhone covers the full width of the screen.
- A page in Simple mode no longer stays shifted up, with its header hidden, after the app scrolls to a field.
- The header of the Usage page on the iPhone has no loose "/" marks.
- The small limit bars at the top of the Marion Code usage page show their empty part.
- A role shows one tooltip, not two, and its label no longer wraps in a small chip in the sidebar.
- An Ollama Builder on this Mac waits for free memory before it starts, as a local chat does. It shows the memory
  notice with "Send anyway", starts by itself when memory is free, and does not hold up other Builders in the same folder.
- Marion Code starts again by itself after a crash. After five failed starts it stops and shows the reason.
- A Builder continues in the same thread after Marion Code or Marion Agent restarts, and its bot gets one report.
- A Builder no longer stops because the Mac was asleep or because it waits for your answer.
- Parallel Builders in separate copies keep their own threads, so a follow-up reaches the right one.
- When one of several Builders fails, the others continue. The bot that asked gets one answer that tells what finished
  and what did not.
- A bot that asked for Builder work gets its answer after a restart, also when the Builder was stopped or the chat is long.
  An answer that could not be sent is sent again, and it arrives once.
- An Ollama Builder obeys the access mode of its thread. Without Full access, its file tools stay in
  the folders of the thread, and it asks before each command. Before, it did not get the mode.
- Pi no longer stops a run after the Mac sleeps or while a long tool still works.
- Threads of bots on Ollama, OpenCode and Antigravity now compact when the context is full.
- A compaction no longer fails because the Mac slept.
- Marion Agent now tells you to open it again after you turn on Screen Recording.
- A late context usage answer from Claude is now used.
- End an Ollama turn with a clear error when Ollama stops responding. Before, the turn waited
  forever.
- Keep the tool results of an Ollama chat after Marion Agent restarts.
- An agent on Ollama can answer a request of another agent. Before, it asked for the send tool by its
  full name, and Marion Agent did not find it.
- An agent is deleted or restarted also when its provider process does not end. Before, the delete
  could wait forever.
- An Ollama Builder puts its files in its own folder. Before, it could write them in the folder of the
  bot that asked.
- A mission goes on after a network or provider problem, a crash or a restart. It tries again with
  longer waits. Before, three such problems could block the mission.
- Missions, usage limit waits and routines start again at once after the Mac sleeps, each one time.
- A routine that skips missed runs no longer runs late after the Mac sleeps through its time.
- Work that waits for a usage limit no longer waits forever when the provider gives no reset time. After
  three checks, one waiting message tries the provider.
- Marion Code on the iPhone works after Tailscale starts later than Marion Agent, without opening Settings on the Mac.
- On the iPhone, "Back to Marion Agent" and the thread title show in full, the terminal button is gone while the
  terminal is off, and Approve and Decline are easier to tap.
- Linux computers in Settings shows the error and a Retry button when the first check fails. Before, the tab stayed
  empty.
- In Advanced mode, Settings, Shortcuts, a new bot and the mode switch close Marion Code first. Before, they opened
  behind it. These shortcuts also work when you type in Marion Code. A running Builder continues.
- When Marion Code closes, the keyboard goes back to the button that opened it or to the message box.
- A label that shows for the keyboard no longer stops clicks in Marion Code and other embedded pages. A label that shows
  for the pointer lets the click through as soon as you press.
- The subagent count shows stopped subagents on their own. Before, it counted them as done.
- Two focus rings that did not show (subagent rows and the usage badge in provider settings) show again.
- In Simple mode the first switch to another chat glides like the later ones.
- On an iPhone, the install sheet, toasts and the connection notice use the colours of Light, Soft and Dark. In
  landscape the app no longer adds the side safe areas two times. Closing panels finish their animation before they go.
  Only small icon buttons get the larger touch area, so text buttons no longer take taps from their neighbours.
- Computer Use and Linux computers in Settings show their rows with a quiet "Checking" state at once. Before, the page
  could be empty for a moment. Agents and data opens a section only when its content is ready. The Vault page closes
  fully when you leave it, so a password that you showed does not stay loaded.
- After the app starts, the keys that you press stay in the chat. Before, Marion Code loaded in the background and took
  the keyboard, so letters went into its hidden message box and Escape and other shortcuts did nothing. When you open
  Marion Code, the cursor is in its message box.
- An Antigravity Builder starts in the installed app. Before, each run failed with "Failed to open
  antigravity provider session", and Settings still showed Antigravity as ready.
- An Antigravity Builder gets the Marion Code tools in the installed app, such as handing work to
  another Builder.
- Marion Code deletes a worktree in the installed app. Before, it showed "failed to delete" and
  left the folder behind, also after a run that could not start.
- In the installed app, Marion Code reads the text of Word, Excel, PowerPoint and other documents
  that you attach to a thread. Before, the agent got only the file path.
- In the installed app, you can continue a Claude thread by hand, and fork a Claude thread that uses
  a second Claude account. Before, this failed with "Claude Agent SDK query failed."
- Peer links in Marion Code find computers by name in the installed app.
- In Settings, the highlight now slides from the old tab to the new tab from the first press after you open Settings. You no longer see two highlights, a dim highlight, or a jump.
- Settings tabs change at once. The old page no longer fades over the new page, and a page that still loads keeps the old page on screen until it is ready, so you never see an empty page.
- A press on the tab that is already open does nothing.
- Arrow keys in the Settings tab list move the focus only. Press Enter or Space to open the tab, so pages do not load on the way.
- When agents change in the background, the Settings tab list keeps its place and your focus.
- Settings keeps the tabs that you opened, so they open at once the next time. A hidden tab stops its live updates until you open it again.
- The Agents and data settings get the same sliding highlight.
- In Simple mode, Escape closes Settings each time, also after you press a tab or an arrow key. Escape on an open menu or a dialog inside Settings closes only that menu or dialog.
- In Simple mode, Settings is a real dialog: the focus stays inside it, the sidebar behind it cannot be used, and screen readers announce its name.
- In Simple mode, menus in Settings are never cut off by the edge of the Settings window.
- Keep the cost that a provider reports for a turn. Before, Marion Agent dropped some of these costs.
- Estimate a cost when one price is missing, such as the cache write price, and mark it as an
  estimate. A model with no known price stays unpriced and never shows as free.
- Free and local models, such as Ollama, now always cost $0. They no longer show as unpriced, and a
  price list entry with the same name no longer adds cost.
- Usage and Stats now show the same spend. Both use your prices and the price list in the same way.
- A turn on an added account now gets the billing of that account. Before, the default account
  decided if the turn was API spend or plan use.
- Claude cache writes now cost 1.25 times the input price for 5 minute writes and 2 times for 1 hour
  writes, when Claude tells us which kind it wrote.
- Reading the Marion Code price list no longer slows the app. The app now reads it in the
  background.
- Stats now shows API spend and subscription value on their own line, and long card text wraps.
  Before, the card cut this text off.
- Plan limits now change at once when you turn a provider on or off.

### Security

- Marion Code on the iPhone goes through its own HTTPS port. Only a paired iPhone gets through, and "Unpair all" closes
  open connections at once. The key of Marion Code stays on the Mac.
- On the iPhone, Marion Code accepts only the actions the Builder needs. Settings, installs, source control and other
  changes to the Mac stay on the Mac, and a message that the Mac cannot read closes the connection.
- A removed iPhone can no longer send a request while Marion Code is starting.
- On the iPhone, Marion Code reads and lists files only inside your projects and their worktrees. A path outside, a
  link that leads outside or your home folder is refused.

## [0.82.1] - 2026-12-16

### Added

- Show the weekly limit of each Claude model that has its own limit, such as Fable, under Claude on the Usage page, in
  the usage card and in Settings > Providers.
- `USER.md` and `MEMORY.md` in the folder of each agent show what the agent learned, between two markers. Your own text in these files does not change.

### Changed

- Show only the Gemini limits of Antigravity. The "Claude and GPT models" rows are gone from each place that lists
  limits.
- Put the agent, cost and tokens, and time range controls of the Usage page above the report that they change. The
  selection slides, and the old report stays until the new one is ready.
- Show the providers on the Usage page in full rows of equal height, without an empty place.
- Show one calm message with a "Show tokens" button when the models of a range have no known price.
- Line up the numbers, small charts, labels, icons and table columns on the Stats page.
- Save each phone alert switch at once, and each alert text when you leave its field or press Enter. The Save button is
  gone. A text that is not valid shows its error at the field and stays there.
- Use the same color for a provider on the Usage page, on the Stats page and in the profile.
- Tasks, Sessions, Usage, Stats, channels and chats change with one short fade. The old page stays until the new page is
  ready, and the page no longer goes empty or moves during the change.
- Settings: the highlight slides to the section that you select, and the old section stays until the new one is ready.
- Long chats with code, tables, diagrams and pages open much faster and without stops. The last messages show first, and
  the earlier ones come a moment later.
- Simple mode: a right-click on a channel opens the same menu as in Advanced mode: New channel, Pin, Move to, Edit
  channel and Delete channel. A pinned channel shows at the top with the pinned bots.
- Simple mode: when the order of the bots changes, the rows slide to their new places.
- Learning asks you nothing anymore. Agents save what they learn from your chats by themselves, after each reply. The "Waiting for you" list, the approve, edit and reject buttons and the Learning row in the sidebar are gone.
- Settings > Learning > History also shows what an agent did not save, with the reason. Learning never saves text about security, permissions, passwords or payments, and it does not change items that you wrote.
- "Learn after every response" and "Weekly cleanup" are now on. Marion Agent turns them on one time; your later choice stays.
- Server settings > Memory > Skill learning is now Automatic or Off. The "Ask first" choice and its question card in the chat are gone; a server that had "Ask first" now uses Automatic. Old questions stay in the chat as plain history.
- In Marion Code, thread details open on top of the chat and fade in and out. Before, the chat, the header and the
  message box moved to the side, and the left sidebar could open or close the details.
- In Marion Code, the selected thread and the selected settings section have one highlight that slides to the new
  choice. Before, the highlight jumped.
- In Marion Code, a thread or a settings section fades in over the old one, and Settings and Usage slide up when they
  open. Before, they changed in one hard step.
- In Marion Code, the command palette keeps its height while you go through New project, Add existing project and
  Local folder. Before, it changed size at each step.
- Menus in Marion Code, with the right-click menu, fade out when you close them. Before, they vanished at once.
- The Builder and Reporter icons are now in the title of an agent, below its name, not on its picture. An agent without
  a title shows the name of its role. The chat header shows the icons after the name.

### Fixed

- The model and effort lists in Settings > Models stay open and save the choice. Before, the list closed at once,
  and the app wrote the old choice again and again in the background.
- The Build button in Settings > Linux computers builds the image also when Docker has no buildx component, as with
  Colima from Homebrew. Before, each build stopped at once with "unknown flag: --progress".
- Open Stats at once with its last numbers. The page no longer starts empty or dimmed, and a failed update in the
  background can no longer leave it waiting.
- Show a clear error with a Retry button when Stats cannot load a time range, and keep the last numbers in view.
- Switch between Activity and Share, and between 7 days, 30 days and All time, without a jump of the page.
- Open the Usage page at its top. It sometimes opened scrolled down.
- Keep the standard model of each provider in the default model list in Settings > Models, also when the account does not
  list it. After a change it was not possible to choose it again.
- Show the full name of each limit, such as "Weekly · Fable", in the usage card.
- Highlight an agent row on the Stats page with one rounded shape that has space around the text.
- Open the Usage page for the first time without a stop of the screen.
- Keep the agent, the time range and the choice of cost or tokens on the Usage page while the app runs.
- A channel shows its own picture in all lists: the Simple mode sidebar, search, the "Send to channel" menu and the
  workflow channel list. Before, some of these lists showed `#`.
- The letter in the account circle, the unread numbers and the file type labels are in the exact center of their shapes.
  The Usage and Stats icons are also in the center.
- Simple mode: when the sidebar opens or closes, the text no longer moves over the icons or wraps into single letters.
- Escape and a click outside close a list also when the pointer stays on its button. Before, the label of the button came
  over the open list and the list stayed open.
- When you close What's New and other windows, the focus goes back to the button that opened them.
- The arrow of a label points at its button also near the edge of the window.
- You can move the window by the top of every page, for example Tasks, Sessions, Usage, Stats and Library.
- Marketplace: the Back and Forward buttons work again with the mouse.
- Simple mode: a long role no longer hides the name of an agent in a narrow window.
- Advanced mode: the page title on Sessions, Usage and Stats no longer covers the Back and Forward buttons.
- A label, for example "Switch to Marion Agent", no longer stays on top of Marion Code after the pointer moves there, and
  it no longer comes up after you press its button.
- Hands-off mode opens without a short stop, and the sound wave is in the center.
- When earlier messages load while you scroll up, the messages stay in their place.
- "Show the original message" always brings the message to the middle of the chat.
- Marion Agent now also finds plain headings such as "About the owner:" and "LESSONS LEARNED" when it splits `AGENTS.md`. Settings > Learning names each agent whose file stays in one part, and why.
- A mission tries a step again after a short provider or network problem, at 15, 45 and 120 seconds, and a cancel, a pause or a restart ends the wait.
- The Mac stays awake as soon as a mission starts, and can sleep as soon as it ends.
- Phone notifications to ntfy show titles with accents and other letters correctly. When a push service refuses a notification, the log has the reason.
- The switches in Settings > Learning change at once and no longer flicker. The answer to "Learn from this chat" shows in the row of that agent, and an error stays in view.
- The Back to Marion Agent button in Marion Code is in the sidebar again, directly above Settings, Pull requests,
  Issues and Usage. Before, it was in a bar at the top of the window. When the sidebar is closed, a small button stays
  in the same corner.
- The Settings, Pull requests, Issues and Usage buttons in Marion Code stay in place when you open one of those pages.
  Before, they moved to the side.
- The filter buttons on the Issues page of Marion Code do not move when the issues finish loading.
- A thread with an open terminal shows the terminal at once the first time you open it. Before, the message box moved
  up half a second later.
- In Marion Code, a press on a thread directly after you close Settings or Usage opens that thread. Before, the press
  was lost.

## [0.82.0] - 2026-12-15

### Added

- Each agent now has a role: Builder, Reporter, or Builder + Reporter. Change it with one click in the
  agent settings. The sidebar, the chat header and the work cards show the role.
- Builders can run on Antigravity, OpenCode and Ollama, as well as on Claude and Codex.
- The work card shows when a Builder waits for you, with a button that opens the exact thread.
- Settings > General shows the real state of each Mac permission: Full Disk Access, folders, external
  drives, Accessibility, Screen Recording and Automation for each app. One button opens the correct
  page in System Settings.
- Settings > General can set up Marion Agent Local Signer with one click, so that macOS keeps the
  permissions after an update.
- You can set for each agent when it compacts its chat. The default depends on the role: 180,000 tokens
  for a Reporter, 400,000 for a Builder, less on a smaller model.
- An agent can search its own past chats.
- Learning undoes a change that it made by itself when the agent fails more often after it, and shows
  what it undid.
- Each agent gets two small skills from Marion Agent: rules for honest work, and a short guide for its
  role. Audits and research go to Gemini unless you say otherwise.
- Settings > Team shows how many tokens each shared memory and skill uses, and warns when one conflicts
  with your settings.
- You can set for each agent what it does at a usage limit: wait for its own model, use a backup model,
  or follow the app setting.
- You can keep a Gemini reserve (15% by default). Below it, background reviews and low-priority routines
  wait, so your Gemini agents can still answer. Scripts can check it with `marion-agy`.
- A plan now shows as a live card: done steps have a check, the current step turns, and open steps have a
  dashed ring. Under the card, a live row shows the current step and how long the work runs. Click it
  to see the full step and the steps so far. The timer counts from the real start, also after a reload.
- While an agent works on a plan, its activity line and its Work Card show a small ring with "1/5 steps".
- A pill at the top of the chat shows "3 subagents running" or "2 builders running". Click it to open a
  worker, or to open the Marion Code thread of a Builder.
- You can attach HEIC and HEIF photos, such as iPhone photos. Every bot can read HEIC, HEIF, AVIF, WebP,
  GIF, PNG and JPEG images: Marion Agent converts them for each model when necessary.
- Click the live step row to see the full command, its output so far and its timer. A row
  shows "No output yet" until the command writes output. The row comes back after a reload.
- A Builder work card shows its plan as a steps ring. Click the ring to see the checklist.
- Settings has a new Phone page: one switch, a QR code, a link, and three steps to add Marion Agent to your iPhone Home Screen.
- On the iPhone, Safari shows a short Add to Home Screen guide with pictures. Tap Not now to hide it for 3 days.
- After you add it to the Home Screen, tap Allow notifications once to get alerts on the iPhone.
- An Action Card, an approval, a blocked bot or a finished mission can alert your iPhone. Tap the alert to open that chat.
- Alerts can also go to ntfy or iMessage. Each has its own Send test button in Settings > Notifications.
- Turn off Show details in alerts to send only the alert type, with no names or text.
- The phone app has its own Home Screen icon and start screen.
- New Missions in bot settings: give a bot an objective, acceptance criteria, a hard deadline and a token or plan budget, then start it and let it work overnight.
- A bot closes a mission criterion only with evidence, and it cannot end a mission while criteria are open and time and budget remain.
- A running mission shows in the chat above the message box with its criteria, time left and budget used. You can pause, resume or stop it there.
- When a mission is blocked, its card shows the reason and stays until you answer or stop it.
- At the deadline or budget limit, the bot writes a final report and the mission ends. Missions continue after a restart and keep the Mac awake.
- A bot can propose a mission. It starts only when you start it.
- The mission form has "Save draft" and "Start now", a budget with thousands separators and a hint, and each criterion's evidence shows under that criterion.
- Settings > Phone now shows an 8-digit code beside the QR code. Type it on the iPhone when the Home Screen app asks to pair. It works one time, for 10 minutes, and a new code shows after 5 wrong tries.
- CSV and TSV files open as a table with a button for the source text. SVG files open at a size that fits.
- On the iPhone, Settings > Phone shows that the iPhone is paired, the state of notifications with a button to turn them on, and Unpair this iPhone.

### Changed

- Each Builder run is now a real Marion Code thread. You can open it, write in it and continue it from
  Marion Code. Before, Marion Code showed a Builder run but you could not write in it.
- "Open in Marion Code" now opens the exact Builder thread. Before, it opened only the folder.
- Full access now applies at once to Claude, Codex, Antigravity, OpenCode and Marion Code. Before, some
  agents still asked until a restart.
- An agent with the Builder role can change project files itself. Before, every Claude agent was
  refused, also with Full access on.
- When you turn a provider off in Settings, no Builder can run on it.
- Marion Agent compacts a long chat as often as it needs. Before, it did this only once for each chat.
- Antigravity, OpenCode and Ollama agents move to a new session only after a checked summary is ready.
- Marion Agent splits the instruction file of each agent into SOUL.md, USER.md and MEMORY.md. The
  original file stays as a backup.
- With Full access on, Learning creates and improves the skills of one agent without an approval. Each
  change has an Undo.
- A new routine that runs at night (22:00 to 07:00) now runs once after a missed time by default. You
  can change this per routine. Existing routines keep their setting.
- Large images are made smaller for each model, also for Ollama, Pi and Codex. An animated GIF goes to
  the model as its first frame.
- The pairing link works one time and stops after 10 minutes. It no longer holds your phone key.
- Mission turns show in the chat as one short line, such as "Mission continues", not as a message from you. Click the line to open the mission.
- The mission card above the message box has one frame and a compact title row. Long criteria lists fold away, and the blocked card fits on a phone screen.
- Settings > Phone shows clear states: Off, Starting, Ready, Tailscale not installed and Tailscale not signed in.
- The iPhone app opens in Simple mode, with the back button and the chat title in one row and no wasted space at the top.
- A mission turn that waits in the queue shows as a short line such as Mission continues, with no edit or steer. Deleting it pauses the mission.
- Nothing shrinks or zooms when you press a button or open a menu, dialog or tooltip. They fade with a small slide, and they close with a short motion too.
- The sidebar slides open and closed, the line under All and Unread glides, and switches keep a round knob.
- When you change the model of a bot, a short message offers Undo.
- Settings search finds every page, provider option, bot role and compaction setting from any place, and opens the exact row.
- Disks of deleted bots show the name of the bot and the date. Disks of another Marion Agent copy do not show and cannot be deleted.
- iPhone setup in Settings > Phone now has 5 numbered steps: install Tailscale on the iPhone, scan the code, Add to Home Screen, type the code and Allow notifications. The code sits beside the QR code.
- On the iPhone, chats slide in and out like iPhone apps. Page titles, bot settings and Routines line up with the back button, and Usage needs less space at the top.
- The notice about a new Claude, Codex or Gemini version hides after 10 seconds. A dot on Settings shows that
  an update waits.
- Search shows plain text instead of code, and says how many messages it found. The lists for / and @ are as
  wide as the message box.
- Usage, Stats, Sessions, Library, Workflows and Tasks: titles line up with the content, numbers say what they
  count, pale text is easier to read, and "View daily data" works.
- On the Mac, Cmd+W now closes the main window. Marion Agent keeps running, and the iPhone stays connected.

### Fixed

- An agent that is set to wait no longer changes to another provider in the middle of its work.
- After a restart, an agent on a backup model returns to its own model when the limit has reset.
- A message to an agent at its usage limit no longer starts an endless loop. It tries one turn.
- When Marion Agent cannot read the usage of an account, one long turn no longer blocks all other agents
  of that account.
- A shared skill is updated on every agent when you change it. Before, an agent kept the first version.
- A Builder on Gemini no longer fails with "spawn gemini ENOENT". It runs on Antigravity.
- A Builder that makes no progress for 20 minutes stops and frees its folder. Before, it could block the
  folder until a restart.
- When a Builder result cannot be saved, the work card shows the failure and the agent gets a report.
- "Back to Marion Agent" stays on the Marion Code page after the page loads.
- Learning keeps its place when a review fails, reads long messages, and no longer blocks normal
  lessons about models or code.
- When a teammate starts a Builder for your bot's request, your bot now gets the Builder's final report,
  not the "Started a Builder" note. With two Builders, the answer waits for both. This also works after
  a restart.
- A bot that waits for a teammate now always gets one answer or one short failure note: when the
  teammate's turn is lost, ends too early, its Builder fails or stops, or a message joined a turn that
  ended without an answer.
- A teammate can now answer a follow-up question from the bot that started the conversation.
- Your Mac stays awake while a Builder runs, while a bot waits for an event, and when a routine is due
  in the next 15 minutes. It can sleep again when that work ends.
- An interrupted routine run that a script or webhook started now runs again one time after a restart.
- "Check-in" routines no longer stop after 6 runs a day.
- A question card from a routine no longer closes after 10 minutes. Your answer reaches the bot later.
- The Marion Life outbox waits longer after each failure, stops calling for a while when Marion Life
  fails again and again, drops data that Marion Life cannot take with one log line, and no longer
  rewrites its file when nothing changed.
- Turned photos now reach every bot upright. When Marion Agent converts a photo, it removes the location
  and other metadata.
- A missing or broken image no longer stops the message or drops the image without a word. The bot and
  the chat show a short note, and the bot answers the rest of the message.
- `marion.read_image` now opens HEIC, HEIF, AVIF, WebP and GIF images too.
- A question card from a bot now stays open after Marion Agent restarts. When you answer it, the bot
  gets your answer one time. Questions for passwords, keys and plugin requests still end at restart.
- A script or webhook routine run that a restart stops runs again one time only.
- A teammate request whose Builder ends very fast now gets one answer. A request that waits for a
  Builder no longer stays open for ever when the Builder report is lost.
- A teammate answer that comes after a very short turn now starts the asking bot at once.
- A bot without a plan also shows the command that runs now.
- On the phone, the Builder card title uses two lines, with its badges on the line below.
- Mac notifications now also come when the main window is closed.
- Undo of a learned change no longer overwrites your later edit. It tells you that the entry changed.
- A mission now counts each turn in its budget, also a turn that ended while the mission was blocked or
  paused.
- When a teammate's Builder fails, your bot now also gets the text that the teammate wrote in that turn.
- A mission card keeps your typed answer when it cannot be sent.
- Settings search now finds the settings on the General page of a server. Alert settings that cannot load
  show the error and a "Try again" button.
- The message preview closes with one smooth motion. Before, it flashed at the end.
- When a provider stops during a compaction, the bot waits before it tries again.
- The side panel shows its separate buttons again when tabs close and there is space. Before, they stayed in
  one menu.
- The split of a bot's AGENTS.md into SOUL.md, USER.md and MEMORY.md no longer hides text from the bot. A
  part that is too long stays in AGENTS.md. Learning > History shows each split, and Undo puts the file
  back and keeps your later edits.
- After a long break, the phone loads all data again and changes to a new app version by itself. It waits
  until you stop typing.
- The phone can no longer see the pairing link or code, or change where urgent alerts go. Do that on the Mac.
- Two cards with the same title on the phone no longer share one draft.
- A message no longer stays on "running" when the end of its turn has an internal error.
- When the phone loses the connection, it catches up without a reload. Your draft and half-filled cards stay.
- On the phone, small buttons are easier to tap and long agent names in Waiting for replies no longer overlap.
- The iPhone pairing page opens the number pad, tells you where to find the code on the Mac, accepts a pasted link, and has a Pair again button after a wrong code.
- On the iPhone, Settings opens as a full-width sheet, agent settings fill the screen, and notices no longer cover the back button.
- On the iPhone, long placeholders in the message box stay on one line, and Waiting for replies keeps Take over in view.
- A change of the settings of a bot no longer moves its last message time in the chat list.
- Marion Code: the side panel is a sheet in a narrow window, main buttons match Marion Agent, Settle is now Mark as done, and errors use plain words.
- A Claude bot no longer hangs when a step ends without text. More hidden failures go to the log.
- Marion Code: the details panel of a thread opens again beside the chat. Before, its button did nothing
  inside Marion Agent.
- Settings: a control that you cannot use now looks inactive, and the main buttons have the same color as in
  the rest of the app. Notices open below the buttons at the top of a chat, not over them.
- The iPhone pairing page has one button in the colors of the app and sits at the top of the screen.
- On the iPhone, a long reply quote no longer moves the chat sideways, and settings rows no longer show large empty spaces.
- A full chat is not made smaller again and again when that frees no space. A large paste still makes the chat
  smaller first when there is space to free.
- A newer question from a routine replaces the older question of a routine in the same chat.
- A program in your own tool folders, such as Volta, is found before one in the fixed folders.
- A link to a missing file outside the shared folder now says that the file must be inside the shared folder.

## [0.81.25] - 2026-12-14

### Changed

- The Mac stays awake while agents work or wait for a quota reset, even when "Keep this computer
  awake" is off.
- Claude agents can run a foreground command for up to 3 hours. Before, the limit was 10 minutes.

### Fixed

- Gemini agents now wait for the quota reset when Google reports a spent quota in JSON form. Before,
  Marion Agent did not see that report as a usage limit, so each queued message failed in turn.
- A lead agent can now send work to teammates for as many rounds as it needs. Before, a teammate's
  result counted as one more step between agents, so the lead was refused after about 4 rounds.
- A long command with no output now runs for up to 3 hours before Marion Agent ends the turn. Before,
  Gemini ended it after 30 minutes and Claude and Codex after 60 minutes.
- After the Mac sleeps, Gemini turns continue. Before, the time asleep counted as silence, so a
  running turn could end at once.
- When a teammate's turn stops for a reason other than you, the agent that asked gets a note at once
  and can send the work again. Before, it waited for an answer that never came.

## [0.81.24] - 2026-12-14

### Added

- The sidebar shows Gemini plan usage next to Claude and Codex.
- When you switch agents in the sidebar, the selection slides to the new row.
- New berry and fruit avatar shapes: strawberry, raspberry, cherries, grapes, apple, pear, peach,
  lemon, banana, pineapple, watermelon and avocado.
- Sessions page: see every agent chat, coder run and Claude cloud session in one list. Filter by
  Reporters, Builders or Cloud, by provider and by agent, and sort by most recent.
- Work cards show a context wheel (for example 312K / 1M) and a usage wheel for the whole run,
  subagents included.
- Stats page, like the Statistics view of the old app. Settings › Import › Import stats reads the
  old app's database, saves a copy of the stats in Downloads, and adds them to the page.
- Hands-off mode (⌘⇧H or the car button): talk with your main agent, hear its answers, and approve
  requests with big buttons.
- Dictation shortcut, ⌘⇧D by default. Change it in Settings › Shortcuts or Voice.
- Settings › General › Permissions › Allow all asks for the microphone, Accessibility, Screen
  Recording and Automation in one step.
- Universal skills have a "Universal" badge and their own group in skill lists.
- Settings > Learning > Save memories without approval. Agents add new memories and lessons at
  once. Skills, edits, removals and rules about approvals, models, effort, permissions and secrets
  still wait for you. It is on by default.
- Settings > General has chat color choices: your bubble color (your color or the agent's color),
  your text color, the agent bubble color (theme or the agent's color) and the agent text color.
- A work card shows each coder run and Claude Cloud session in chat: the provider, model, local or
  cloud, the status and time, the steps, any error, and small Session and Context usage circles.
- The steps line of each answer shows the model and effort that did the work.
- Coder runs get the agent's MCP servers (such as Marion Life and Composio) and its folders.
- The agent highlight slides when you switch agents. Pages, settings tabs, hovers and button
  presses move smoothly.
- Settings > General > Full access. One switch lets all agents and routines do what you ask without
  approval cards, with full access to your Mac. Claude Code, Codex and Gemini run without
  permission prompts. Card fills and payments still ask you. You can stop any run. The sidebar shows
  "Full access" while it is on. The first-run setup also offers it.
- Agents can open pull requests. In a folder with a GitHub clone, ask "open a PR for this": the
  agent makes a branch, commits, pushes and gives you the PR link. Connect GitHub in Settings >
  Connections, or run `gh auth login` once.
- Review and continue unfinished Builder work after a quota failure. Marion Agent saves the checkpoint and asks for approval after checking the reviewed local file.
- When an agent is busy, questions from other agents run in parallel task threads, up to a limit
  you set on the Stats page (2 by default). The running turn is never stopped. In queue mode your
  own messages can also run in parallel; in steer mode they still steer the running turn.
- Builder runs in the same folder take turns, so their edits never overlap. Runs in other folders
  still run at the same time.
- The Stats page has a live Memory card: used, total and free memory, memory pressure, and the
  memory of each loaded Ollama model.
- A slim strip above the chat shows when a local model is loaded or when new work waits for memory.
- A memory limit (85% by default, or high memory pressure) holds new work. Running work goes on.
  Held work starts again on its own when use falls to 75%, with nothing lost.
- Undo and Redo bring back dictation that you stopped or cancelled by mistake. The text comes back
  with a Resume button. The microphone starts only when you click Resume.
- Edit > Undo and Edit > Redo, and their shortcuts, now also undo app actions in the message box.
  Text fields keep their normal undo.
- Find the models that Ollama has installed. Marion Agent asks Ollama when it lists models and when
  you open the model picker. When Ollama is not running, the saved models stay. Models that you
  hid stay hidden.
- Add a Refresh button for the models of a custom endpoint. You can add an Ollama endpoint before
  OpenCode or Pi is ready.
- Show the Ollama, Qwen, Llama, Gemma and Phi marks in the model picker and in Stats.
- Private chat for an agent, in its settings under Permissions. Other agents cannot see, message or change a private agent, and a private agent cannot reach other agents or channels. Only you can turn it on or off.
- A lock badge next to private agents in the Simple and Advanced sidebars.
- Settings → Updates follows each GitHub release build from queued to building, with an expected
  finish time from recent builds. It then shows ready to install, failed, canceled, replaced by a
  newer build, or status unavailable.
- Marion Agent shows one desktop notice when a new version is ready to install. It does not show
  the notice again after a restart, and never for a canceled or replaced build.
- When a local Ollama model is not in memory yet, the work card shows **Loading up the model…** until
  the model starts to answer.
- Work cards show a **Reporter** or **Builder** label. Reporter cards show the bot avatar and name.
  Builder cards show the provider logo.
- A Builder location selector next to the model and effort: **Local** runs Builders on this Mac,
  **Cloud** runs them on claude.ai. Each bot keeps its own choice. With Cloud, every Builder runs in
  the cloud, and Marion Agent never looks for a local folder.
- Each Builder work card shows a **Local** or **Cloud** badge.
- Add a Hint button with a light bulb at the top right of the Simple mode sidebar, next to Sort and New bot. It shows recent changes and opens What's new.
- Show your folders in the Simple mode sidebar. Open and close a folder with a click, and right-click it to rename, move, nest or delete it. Make a folder from the Sort menu, and move an agent to a folder from its menu or by dragging it.
- Show starred agents in a 3-column grid at the top of the Simple mode sidebar.
- Drag agents to sort them in the Simple mode sidebar, in the list and in the starred grid. A drop in the list changes the sort to Manual and keeps the order you see.
- Show 5-hour usage on every work card in Simple and Advanced mode. The usage details show how much of the 5-hour window the run used, the window now, and when it resets.
- Let agents fix one part of a local skill with `patch_skill`, and undo a skill change with `restore_skill_revision`. Each change makes a new revision and keeps the earlier ones.
- Let agents with automatic skill learning save a recurring workflow or design standard as a skill on their own. The skill stays generic, with no personal data.
- Warn once when a new task goes to a chat that holds more than 100K tokens of active context, or that was compacted. The warning says to start a new chat with a short checkpoint.
- Explain each Mac permission before macOS asks for it. A short window tells you what Marion Agent asks for and why, with Continue and Not now. Not now skips the macOS prompt.
- Ask before a sign-in that you did not start opens your browser. The window names the provider and has Open Browser to Sign In and Not Now.
- Add a light and dark mode button. In Simple mode it is next to your name at the bottom left. In
  Advanced mode it is above Settings in the left rail. Click it to switch between light and dark;
  the app fades smoothly to the new colors. If you used Soft, the next switch back to light goes to
  Soft again. Right-click the button to open the theme settings.
- Show a "Hidden" folder at the bottom of the Simple sidebar. Open it to see hidden bots and click
  Restore to show a bot again. A hidden bot that waits for your answer stays in the list.
- In Simple mode, the + button in the sidebar now opens a menu: New Bot, New Channel and New Folder.
  A new folder or channel shows in the sidebar at once and slides in smoothly.
- Simple mode now has the same side panel tabs as Advanced mode: Browser, Files, Threads, Agent
  settings and more. The Browser tab shows the live page in the side panel, so you can watch and use
  the browser in Simple mode.
- A new Linux computer tab in the side panel shows a live view of the agent's Linux computer. You can
  turn it on, start it, put it to sleep, and take control with your mouse and keyboard.
- A new Builder models tab in the side panel sets the default model and effort of Claude, Codex and
  Gemini. Settings > Models keeps the same controls.
- Stats: click an agent to see its own stats. The view shows its providers and models with their
  share of tokens, how the work splits between chats with you, Reporter runs and Builder runs, and
  its turns, tokens, completion rate, active days, busiest day, peak hour, and first and last
  activity. Use the back arrow or Esc to go back, or Open chat to go to the chat. The range tabs
  stay above the agent view and update it.
- Settings › Agents and data › Providers › Show OpenCode. OpenCode is hidden by default.
- Type / in the message box to see a list of commands and skills. Type to filter it, use the arrow
  keys to move, Enter to run, Tab to complete and Esc to close. The commands are /clear, /compact,
  /stop, /btw, /thread, /search, /model, /effort, /fast, /memory, /skills, /instructions, /routines,
  /settings, /usage, /attach, /screenshot, /voice, /teach and /marketplace. Each command gives a short
  message when it is done, or tells you why it cannot run now.
- /effort shows the effort levels and marks the current one. You can also type /effort high.
- Select a skill in the / list, or type /skill-name and a request, to send the request with that skill.
- Phone access: use Marion Agent on your iPhone over your own Tailscale network. It is on by
  default. In Settings > Connections > Phone access, scan the code with the iPhone, then add it to
  the Home Screen. Only paired devices in your tailnet can open it, and "Unpair all" signs them out.
- Marion Code is now built into Marion Agent. Click the Marion Code button in the left rail or the
  Simple sidebar, or press Cmd+Shift+M (Ctrl+Shift+M), to switch between Marion Agent and Marion
  Code while keeping your Marion Code session warm.
- Work Cards now include a Marion Code shortcut button that switches straight to Marion Code and
  opens the run's project folder.
- Marion Code uses Marion Code branding, syncs Light and Dark appearance with Marion Agent, and adds
  motion-blur transitions across menus, dialogs, popovers, tabs, and buttons with no squeeze-in or
  zoom-in button click animations.
- When memory is high, the memory strip has a "Send anyway" button. It lets waiting work start now.
- Settings › General has a "Pause work when memory is high" switch. Turn it off to never hold new
  work because of memory.
- Sessions that bots run in Marion Agent show in Marion Code while they run.
- `bun run ship:local` builds Marion Agent on this Mac and installs it in Applications. A merge to
  `main` no longer starts a GitHub build.
- Marion Code can use Gemini and local Ollama models. Marion Agent turns them on the first time,
  shares its Gemini sign-in and its Antigravity and OpenCode runtimes, and your own installed tools
  still come first. If you turn a provider off in Marion Code, it stays off.

### Changed

- The new agent screen shows each avatar shape once, in two rows. The shape you pick is the shape
  the agent gets.
- New agents get a stem on their berry by default.
- The rocket, cat, bunny, mushroom, robot, microchip, gear, sunburst, flower, pyramid, droplet,
  speech bubble, capsule and plus shapes are replaced by fruit shapes. An agent that used one of them
  now shows a fruit shape.
- The Keyboard settings tab is now Shortcuts.
- Marion Agent no longer keeps secrets or browser cookies in the macOS Keychain. Your saved sign-ins
  and secrets move over and are kept. **Allow the Keychain prompt one last time on the first start
  after this update.**
- Each release is signed with a certificate, so macOS can keep Mac access after updates.
- Hide the short progress notes that agents write while they work. The chat now shows the work card and the
  answer only. Turn on Settings > General > Show progress notes in chat to see the notes again.
- Give the Model and Effort buttons above the Simple mode composer the same height, text and single down arrow.
- Show Builder runs from Claude, Codex and Gemini in Usage. Their tokens and cost now count in Daily cost, Totals, By model and By agent, also for past runs, and each run counts once.
- Show each provider's share of all tokens in Stats. Chat turns and Builder runs are counted apart, and only Builder runs show a completion rate.
- Show the top models with token bars under Providers in Stats, so both columns end at the same height.
- Use new filled icons for Daily streak, Tokens and Messages sent in Stats.
- Close Usage, Stats and Settings with a short fade in Advanced mode. Usage opens with the last report at once, and the charts fade when you change the timeframe, metric or period.
- Show one work card for every agent: Claude, Codex, Gemini, Pi and coding helpers. Each card shows the provider logo, model, effort, usage meters, the trace button and a Working or Done timer.
- Open and close work card steps smoothly. While an agent works, the step list follows the newest step and stops when you scroll up.
- Show the current active context next to the total tokens and cache reads in the usage details. Before, long tool loops looked like a full context.
- Make the Simple mode sidebar the same size as the Advanced sidebar. It now opens and closes smoothly, and its words fade instead of jumping.
- Let the agent list scroll behind the Tasks and Sessions buttons in Simple mode.
- Show the Switch to Advanced mode button without a circle until you point at it.
- Fade between Simple and Advanced mode. In Simple mode, the chat slides in when you change agents, and Settings, Usage, Stats and Sessions now close as smoothly as they open.
- Replace Allow all in Settings > Mac access with Review access. It goes through the microphone, Accessibility, Screen Recording and each Automation app one at a time, and you can skip each one.
- The highlight slides from bot to bot when you change chats in the Simple sidebar, also between
  pinned bots and the list below.
- Bots slide to their new place when you pin or unpin them, move them to a folder or change the
  sort order.
- Every bot in the Simple sidebar shows its role. Pinned bots show the full role on two lines when
  it does not fit on one.
- In Advanced mode, the model, effort and Local or Cloud choices are now above the message box,
  as in Simple mode.
- OpenCode is hidden in provider lists and model pickers. Agents that already use OpenCode keep it
  and keep working. First-run setup still offers Start free with OpenCode.
- Stats: the Providers card is now first and sorts providers by their share of tokens. It shows
  OpenCode only when OpenCode has usage, and always shows Ollama. The Memory card is now last.
- Stats: threads that you start and branches of the main chat count as chat. Only threads that an
  agent or a routine starts count as Reporter runs. An agent's active days count the same days as
  the dashboard.
- Builder runs use your saved default model only when it is from the Builder's own provider.
  Claude Code and Codex now get your saved effort up to Max and Extra high, not only High.
- Full changelog now shows the notes of every version, newest first, with the version and date
  above each one. Before, it showed only the newest version.
- What's new slides up and settles when it opens, and slides down and fades when you close it.
  It opens when the notes are ready, so its size does not jump. Only the notes scroll.
- Reporters now answer in plain chat. The Reporter work card is gone: while a bot works, the chat shows
  one short status line, and its progress notes appear as chat text. The usage rings stay on the chat
  bar. The "Show progress notes in chat" setting is removed, because the notes always show.
- Builder cards now show what the Builder does, like the Claude desktop app: its notes, grouped rows
  such as "Ran 3 commands, Read 2 files", and failed attempts. Select a row to see each step.
- Every Builder (Claude Code, Codex, Gemini) now gets the same Builder base rules, and the skills in
  ~/Marion/Builder Skills. Builder skills are separate from the bots' own (Reporter) skills.
- Stats has a new, calmer layout. An overview strip shows tokens, messages, streak and agent success with small trend lines. Providers, models, agents and roles are now clear tables with inline bars and shares.
- Daily activity has a Share view. It shows, for each day, the share of tokens that each provider used. For All time, it groups the days into weeks or months.
- A Rhythm card shows your busiest weekday and your activity by hour of the day.
- Simple mode shows Tasks, Sessions and Code as one switch on one line.
- The light bulb button is now a gift button named "Changelog". It opens the full changelog
  directly.
- The "+" button of the side panel is now next to the tabs, not in the corner.
- Marion Code uses the same colors and theme as Marion Agent.
- The "Back to Marion Agent" button shows the Marion Agent logo.
- Marion Code opens at once. Marion Agent starts it in the background, so the "Starting Marion Code"
  screen is gone.
- The "Back to Marion Agent" button in Marion Code is now in the sidebar, above the Settings, Pull
  requests, Issues and Usage buttons, where the "Switch to Marion Code" button is in Marion Agent.
- In Marion Code Settings, the selection outline slides to the section you choose.
- Pull requests and Issues in Marion Code fade in when you open them.
- The Tasks page has the title "Tasks", the same name as its button. Its sample rows fade in calmly
  without a blur.
- What's New and the changelog now get the notes of each version when it is built and installed on
  this Mac.
- Marion Code no longer shows links, install commands or mobile apps from T3 Code. The font preview
  and examples use Marion Code names.

### Fixed

- Berry avatars in the sidebar and in other lists are centered in their space. Before, they showed
  too large and moved to the right and down.
- A Claude cloud session no longer fails on Claude Code's folder trust prompt after you approve it.
- Restart to update now restarts Marion Agent on the new version within seconds. Before, the app
  could close, stay closed for about 5 minutes, and then report that the update did not install.
- When an update cannot install, Marion Agent stays open and says why. A copy that cannot take
  updates now says to install the latest DMG one time.
- In a wide window you can click the Marketplace Skills tab and scroll the Marketplace, Usage and
  Schedule pages. Before, these pages did not take clicks or scroll.
- Your messages show white text on a blue bubble. Before, the text was dark navy in the Dark theme.
- The macOS traffic lights no longer cover the back and forward buttons.
- Agents can use folders under Desktop, Documents and Downloads that you add in their settings. When
  macOS blocks a folder, the agent tells you how to allow it and does not ask you to add it again.
- Settings > Connections > Composio fills in the Composio Connect URL and sends the key in the
  header that Composio Connect reads. Before, a Composio Connect key gave an error.
- A Claude Cloud error shows readable text. Before, the spaces were missing. When Claude Code does
  not trust the folder yet, the card says how to fix it.
- A coder run finds a folder by its parent name, for example "Marion Life" for
  `Marion Life/main`.
- Open the turn trace from a Work Card in chat or a task. Coder cards show the requested effort, and thread cards show available usage meters.
- Keep pending Action Cards in view when chat follows the latest message. Ignore repeated responses while a decision is in progress.
- Keep delegated requests and routine runs queued when Gemini reaches its quota. Include completed tool steps when the work resumes.
- Keep quota waits through a restart. Check provider usage before waking parked work.
- Show quota errors from coding tools and keep the Claude or Codex session for the next request.
- Check quota before starting a Builder with approved backups. After a restart, recover the task for review before repeating work.
- Keep a Builder's result through a shutdown. Restore the correct work card and avoid duplicate reports.
- Wait for complete quota readings before returning to a provider. If a Builder loses capacity during approval, check its authorized backups and request any needed approval.
- Save quota-blocked Builder requests across restarts. Recheck capacity at wake and verify folder access and approval before launching.
- Track the Reporter wake until the Builder starts or the wake ends. Show how to resume a request if the wake ends before launch.
- Keep a confirmed quota hold until the provider's reset time when usage reads fail.
- Keep recent quota limits when a usage read fails. Chat turns, routines, and Builders wait their turn when quota is unknown.
- Share quota reservations across chat turns, routines, and Builder runs. Previously, simultaneous runs could each try to use the same remaining capacity on one account.
- Codex and Gemini Builders now get the same rule as Claude Code: wait for every subagent and do not
  start background work. When a Codex Builder exits while a subagent or a shell command still runs,
  its report says so, so a bot does not report unfinished work as done.
- Builder runs in the same folder now run one at a time, in order. A new run waits for the earlier
  run instead of editing the same files at the same time.
- A bot stays marked as working after its own turn ends while its Builder or a background subagent
  still runs, and the mark clears when they finish.
- Marion Agent compacts a chat automatically at most once, also after a restart. The automatic
  compaction now starts at 120K tokens (or 80% of a smaller window). Marion Agent suggests a
  checkpoint from 75K tokens, a new chat from 100K tokens, and after the compaction asks you to check
  the live Git state and files before you trust older details. Builder sessions are never compacted
  automatically.
- A reply to another agent's question now reaches that agent when the question ran in a task
  thread.
- Dictation now shows the words you speak inside the message box. Before, clicking the box during a
  pause split it into two boxes.
- Click the message box during a pause in dictation to keep the spoken words, then type, edit or
  delete. New words come after your text, with no repeated words.
- Dictation stays with the chat where you started it. Other chats no longer show its spinner, and
  Enter in another chat no longer sends that dictation.
- When a Builder exits early, Marion Agent now stops every process that it left behind, and the next
  run starts a new session. An unfinished subagent can no longer keep running or run again and use
  more of your quota.
- Claude Code errors now say what is wrong. A Claude Code that Marion Agent cannot start is a PATH
  or install problem, an account or organization limit is not a sign-in problem, and only a real
  sign-in problem asks you to run `claude auth login`. An earlier session that the signed-in account
  cannot open now starts a new session on the next run.
- Work Card meters now keep three values apart: the run total with its cache reads, the active
  context now, and the 5-hour limit. The 5-hour meter shows the share that this run used, or it is
  marked as the account window for all work. A finished card no longer shows the live account value.
- After a chat used its one automatic compaction, the context meter no longer shows the automatic
  compaction mark. It says that the chat does not compact again by itself, and Compact now stays.
- A bot shows as working in the sidebar while its Builder runs after its own turn ended.
- On a Work Card, a click on the provider logo or the bot avatar now opens the Trace, the same as the
  Trace button. A share of a usage limit is now labelled "run share", not "run total".
- Send the screenshots and pictures that you attach to Claude agents as images. Before, Claude got only the
  file path and often did not look at the picture.
- Keep pasted pictures and attached files in an unsent message after a reload or a restart. Files that are
  gone are removed from the message, and their names stay in the text.
- Send the answer of an action card only once when you press its button more than one time.
- Send Ollama chats straight to Ollama on this Mac. Before, Ollama models went through OpenCode,
  and some models failed with "no user query found in messages" after 10 retries. Saved agents
  that use an Ollama model move to the new route and keep their model. They keep their Marion
  tools, and tools that need your approval still ask for it. A model without tool support answers
  without tools and shows one notice. If you go back to an older version later, that version
  turns these agents into Codex agents and clears their backup models. **Do not install an older
  version after this update.**
- Keep model names such as `huihui_ai/Qwen3.8-abliterated:27b` and `hf.co/owner/repo:quant`
  exactly as Ollama writes them, in the model list, in agent tools and in chats.
- Show a clear message when Ollama is not running or does not have the model, with the
  `ollama pull` command to run.
- Agents no longer ask you each time they push a feature branch of a repository. A push to `main`,
  a release branch or a tag, a force push, a branch delete, and a push to an unknown address
  still ask you. GitHub deletes through `gh` now ask you too.
- The microphone menu of the dictation button now marks System default when the saved microphone
  is unplugged, and names unlabeled microphones in order.
- Long local dictation finishes sooner after you stop. Marion Agent no longer decodes the whole
  recording again: it reuses the text of each 30-second part that the live preview already
  decoded, and decodes only the new audio.
- Recent screenshots keeps focus inside the window when you open History and go back. Tab stays in
  the window, and the screenshots shortcut closes it again.
- The Usage daily cost chart shows the date under the pointer. Before, it showed the first date for
  every bar. Arrow keys move between dates again, and dates with no cost show no tooltip.
- Stats daily activity shows the numbers for the day under the pointer.
- Charts show no focus ring after a click. Keyboard focus still shows a ring.
- Switching between Simple and Advanced mode no longer shows an error, and a queued offline message
  is sent only once when the view changes during the send.
- Sidebar previews no longer show raw Markdown such as `**`, `_`, backticks, `###` or link
  brackets. This applies to agent, channel, people and pinned rows in Simple and Advanced mode.
- What's New now shows the newest release notes in the app when the release number has no notes
  of its own. Before, it showed "No new features in this version".
- In Advanced mode on macOS, the side panel button and its divider now line up with the other
  header buttons.
- On macOS, Back, Forward and the sidebar buttons stay clear of the red, yellow and green window
  buttons at every interface size, in Simple and Advanced mode.
- Turns without steps now show one work card from start to finish, with the real provider, model and
  elapsed time.
- The work card no longer flashes, changes into a plain indicator, or resets its timer while the
  answer streams. Your choice to open or close the steps stays the same.
- Local and custom endpoint turns show the endpoint name and model, and no cloud plan quota.
- A bot no longer edits project code itself. It sends the change to a Builder and reviews the
  report.
- An agent now needs your approval to push the current branch with `git push origin @`, or to push a version tag such as `v1.2.3`.
- Cloud Builders now accept a GitHub clone whose address includes a user name, a token or a port.
- An Ollama endpoint without `/v1` in its address now shows when a model is loading.
- If desktop notifications were off when an update arrived, the update notice now shows after you turn them on.
- Builder stop errors and the skill restore error now use the standard Marion Agent text.
- Price Claude Fable 5.2 in Usage. Before, its tokens showed as not priced.
- Show the Daily cost tooltip only on days with usage, and stop it from sticking to one day after a click.
- Space the Stats daily bars evenly on whole pixels, and show a day's numbers only when you point at a day with activity.
- Stop a blue focus ring from showing when you click a chart, button, tab or menu item. The ring still shows when you use Tab.
- Open recent screenshots with Cmd+Shift+S from any place in the window, also just after the app starts.
- Tell headless Claude Code coder runs to wait for their subagents and not to start background tasks. The coder report now names each subagent that did not finish.
- Stop Chrome from opening the Antigravity sign-in page on its own. Background Gemini usage checks and Gemini sessions can no longer open a browser.
- Stop macOS from asking about the Photos or Music library. Storage scans skip your home folder, Photos and other media libraries, Music, Movies, Mail and Messages, and the screenshots folder can never be one of them.
- Show notes in What's new for each release. Before, What's new was empty for 0.81.12.
- Claude cloud Builders start again. Marion Agent no longer refuses every cloud launch as
  "unverified". It checks the Claude sign-in, Auto mode and GitHub access, then asks you to approve.
- A cloud Builder no longer needs a local clone. Give the repository, and Marion Agent uses a fresh
  checkout from GitHub.
- Marion Agent checks Claude Code again before it says that Claude is signed out.
- Cloud errors now say what to do, for example to run `claude auth login`.
- Show the last message and its time for every bot in the Simple sidebar. Before, bots that you did
  not open since launch showed "No messages yet".
- Sort "Recent" the same way in Simple and Advanced mode. Rows do not move under the pointer while
  you drag.
- When you hide the open bot, open the next visible bot. A hidden bot no longer opens at launch.
- Show a message when the Simple sidebar cannot save a folder or order change, and put the order
  back. The sort changes to Manual only after the new order is saved.
- Keep the right order when you drag two bots quickly one after the other.
- Do not let an older sidebar update replace a newer one.
- Make the expand button of the Simple sidebar always work on a narrow window.
- Move the selection highlight to channel rows in the Simple sidebar.
- Close the Linux computer view when you switch to another bot, so you never see or change the
  first bot's computer. The view stops loading screen images while it is hidden or covered.
- Show the full role of pinned bots in Advanced mode on up to two lines. Before, roles such as
  "Research partner" were cut off.
- Show the full role of each bot in the Simple sidebar list. A long role moves to its own line
  under the name, so the name and time stay readable.
- Show "Marion Agent" in full at the top of the Simple sidebar, also on a narrow window.
- Remove the empty space above the "Hidden" folder in the Simple sidebar.
- Show your full name at the bottom of the Simple sidebar at its narrowest width.
- Keep the outline of the open side-panel tab clear of the panel edge.
- Make the sidebar shortcut (Command-B) in Simple mode work the same as the sidebar button, also
  on a narrow window.
- Two quick clicks on the light and dark button now go back to the first theme, and both fade.
- Keep your custom color theme when you switch between light and dark with the button.
- Remove the second "New folder" item from the Simple sort menu. Use the + menu to make a folder.
- A Builder run that moves to another provider after a usage limit now always uses the fixed
  backup models at Medium effort: Codex, then Gemini 4 Neon, then Claude Sonnet 5.5.
- New bot setup no longer picks a provider that you hid in Settings.
- A file that is still uploading stays in your message box when another window changes the draft.
- The Linux computer view keeps updating when a tooltip is over it.
- Show the full role of each bot in the Advanced sidebar list too. A long role moves to its own
  line under the name.
- The model list no longer jumps to half width for a moment when you switch providers.
- In Simple mode, when the side panel is open on a narrow window, the sidebar becomes the slim
  avatar column so the chat keeps enough room.
- Save drafts that you type in a separate chat window. Drafts now stay the same in all windows, and a sent draft clears in every window.
- Remove the saved drafts of a bot when you delete it.
- Stop a slow queued-message edit in one chat from turning off Send in all other chats.
- Ask before an archived thread opens from Sessions. Before, opening it restored it without a question. Cancel keeps it archived.
- Make "Restore the last workspace on launch" also control the selected bot and the open thread tabs. Before, it only restored the side panel.
- Keep the chat open when you switch between Simple and Advanced mode. Voice conversations and hands-off mode continue, and the chat keeps its scroll position.
- Center the computer icon, the "Local" text and the arrow in the location pill above the message
  box. Before, the icon and the text sat 1 pixel too high.
- Center the name in the tab of a workflow when only one workflow is open. Before, the name sat
  to the left of the tab.
- The model picker keeps one size when you switch between Claude, ChatGPT, Gemini and the other
  providers. Before, it changed height and jumped up and down. Model rows above the Simple
  composer no longer show a border around each row.
- Pinned bots in the Simple sidebar no longer show their name in a tooltip when the name is
  already on screen. The tooltip shows only when the sidebar is collapsed.
- When the window is wide enough, the chat stays in the same place when you open or close the
  sidebar. The chat moves or gets narrower only when the window is too narrow for both.
- The side panel no longer goes blank. When the open tab has no content (for example after you
  switch agents, when a file preview fails, or while a pane loads), the panel shows the list of
  panes, a loading note, or an error with Try again.
- Builder runs now use the default model and effort of each provider from Settings > Models when the
  request names no model or effort. Before, Builder runs always used the built-in defaults.
- In Simple mode, a channel with the side panel open no longer pushes the panel past the window
  edge, and the channel header shows the side panel button.
- The Builder models pane no longer shows an effort setting for Gemini, because the Gemini CLI has no effort setting. The note now says that the Gemini effort applies only to chats.
- After a reload, the model pill above the message box shows a gray placeholder until the agent's model loads. Before, it could show a wrong model name for a moment.
- In the Soft theme, the selected page icon in the left rail now has a blue highlight, so you can see it.
- When you stop a Builder, its card and the Sessions page now say "Stopped" with the time it stopped
  and the time it started. Before, a stopped Builder said "Done". A stopped step in the Builder
  activity list no longer counts as failed.
- Stop now also ends the shell commands that a bot runs in the background, and the bot does not start
  a new turn to report them. Before, a background command kept running after Stop.
- When you stop a bot's answer, the steps line under it says "Stopped after" and the time.
- A word after / that is not a command or skill is no longer sent to the bot by mistake. To send it
  as a message, press Esc and then Enter. A message such as "/clear the cache" is sent as a message
  and does not clear the chat.
- A bot no longer seems to stop for no reason: its answer shows after 6 seconds without new text,
  even while the turn is still open, and a Builder card updates within 1.5 seconds, also during a long
  command.
- A bot now starts Builders in one step, and Gemini bots no longer use their own hidden subagents for
  project work. Bots say in one or two sentences what they start before they wait.
- A Builder now runs the model you asked for. A name like "Opus 5.5" becomes claude-opus-5-5, and an
  id that is not a current model, such as claude-opus-4-5, is refused with the list of current models.
- The "Show agent steps" setting now opens the steps of teammates in channels; in a chat, select the
  steps line under an answer.
- A link to a local file whose path has spaces, such as `[query.sql](/My Files/query.sql)`, now
  opens the file in the side panel. Before, the chat showed the raw link text.
- Cmd+A (Ctrl+A) and Edit > Select All in an open file in the side panel now select only that file,
  not the whole window.
- Owner approval checks for `find ... -delete` and `find ... -exec rm` commands now inspect paths
  after leading `find` flags such as `-L`, `-H`, `-P`, and `-f` instead of treating them as inside
  the workspace.
- Phone access WebSocket connections now handle socket and send errors cleanly instead of risking an
  unhandled error event in the main process.
- Database integrity checks at startup now enforce a bounded execution timeout after the database
  host starts, preventing an indefinite hang on a damaged or locked file.
- Streaming delta retries now use capped exponential backoff on persistent SQLite storage errors.
- Startup recovery and runtime queries now reuse `readActiveTurnId`, indexed message columns, and
  cached SQLite statements, and usage report caching in the renderer is bounded.
- Marion Code now starts in the installed app. The update before this one left out the files that
  its server needs, so it showed "Marion Code could not start".
- Restart in Marion Code now waits for the old server to stop, also after a slow start timed out,
  so it no longer fails with "already running". Two quick restarts no longer leave an extra server
  running.
- Marion Code finds `codex` and `claude` from your login shell, so it can use them when you open
  Marion Agent from the Dock or Finder.
- Marion Code no longer adds its own install folder as a project named "server".
- Marion Code now uses Auto mode by default, not Full access, and uses Codex GPT-6.2 Sol at Medium
  effort by default. If you chose Full access before, choose it again in Marion Code settings.
- Cmd+Shift+M inside Marion Code now goes back to Marion Agent. If you set a different key for
  this in Settings, that key works inside Marion Code too.
- After you used Marion Code once, a black bar no longer pushes the window down.
- In Simple mode, the "Back to Marion Agent" button sits in its own top bar and no longer covers
  Marion Code controls or the window buttons.
- The Marion Code button in the Simple sidebar has its own row and no longer covers the bot list.
- In Simple mode, the message box and chat now fill the space when you open or close the sidebar or
  the side panel.
- In Simple mode, the "Memory is high" notice is a thin bar above the chat again. Before, it took
  half of the chat area and pushed the chat to the side.
- Agents now always ask before a `find` command deletes files outside their workspace, also when it
  uses `--`, combined flags such as `-Lx`, or `-exec /bin/rm`, `-execdir unlink` or `-ok rm`.
- Marion Code opens only in the main Mac window. Chat windows and the phone no longer show its button,
  so a chat window can no longer lock itself, and the phone can no longer start Marion Code or receive
  its private address.
- While Marion Code is open in Simple mode, the hidden chat no longer takes typing or keyboard focus.
- Work cards for cloud runs no longer show the "Code" button, because their folder is not on this Mac.
- When the database check after an unclean exit takes too long, Marion Agent no longer runs it a second
  time on the main thread, so a large database no longer freezes the app at startup.
- App builds now package Marion Code with the exact library versions the project lockfile installs, and
  local builds always rebuild Marion Code first, so a build never ships an old copy.
- Cursor is no longer a provider. Agents that used Cursor now use Codex GPT-6.2 Sol at Medium effort
  and follow your default model. Your past Cursor chats stay readable.
- Cursor is no longer a provider in Marion Code. The packaged app no longer includes the Cursor SDK.
- Marion Code now uses the Marion name everywhere, also in its settings, files and tool names. Your
  saved drafts, settings, project files (`t3.json`) and sign-ins keep working. Marion Code no longer
  sends usage data to T3.
- Marion Code starts again in the installed app. Before, it stopped at "Marion Code could not start"
  because a part that it needs was missing from the app.
- When Marion Code cannot start, the error now shows the real cause, not a line of program trace.
- Copy buttons and voice input work inside Marion Code. Before, the app refused clipboard and
  microphone access to Marion Code.
- Links that Marion Code opens in a new window, such as "Install" and "Open link" in its notices,
  now open in your browser. Before, nothing happened.
- If Marion Code does not finish loading, it shows a Restart button after 30 seconds. Before, it
  could show "Starting Marion Code…" with no way out.
- Marion Code no longer keeps old sign-in cookies from each start. Many starts could make it stop
  loading.
- Marion Code projects without a folder now start in your home folder, not inside the app.
- Restart now stops a Marion Code server that does not quit, so two servers never run at once.
- Opening Settings in Simple mode now closes Marion Code, so Settings is not hidden behind it.
- The Simple sidebar no longer keeps empty space for the Marion Code button where it is hidden.
- Memory pauses new work only when macOS memory pressure is very high or a local model fills memory.
  Before, normal memory use of cloud bots paused all new work.
- You can drag the window by the memory strip at the top.
- A right-click no longer opens the inspector.
- Side panel tabs close smoothly. The other tabs slide into the space.
- The switch between Simple and Advanced mode fades smoothly. Before, the two layouts showed on top
  of each other.
- The sidebar no longer jumps while you resize it. Before, the role names of bots broke onto new
  lines.
- Panels no longer animate while you resize the window, so the window resize is smooth.
- In the bot avatar editor, the Glow and Stem switches have space from the edge, and the background
  is less transparent.
- In Marion Code, the chat box stays at the bottom, the "Marion Code" name sits on one line, and the
  header buttons show a hover state and respond to each click.
- When you close the Marion Code sidebar, the thread details panel no longer opens by itself.
- In Marion Code Settings, a section that loads fast no longer shows gray loading bars for a moment.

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
- Builds have a stable ad-hoc signature, so each version can update the one before it. **Install
  this version from its DMG one time. Later versions install from the Update button.**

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
