### Added

- A bot can name the earlier Builder run that a follow-up continues when several Builders worked in separate copies of
  one folder.
- Marion Agent removes the separate copy and the branch of a Builder after its work is merged. It keeps every copy with
  work that is not merged or not committed. Files that Git ignores in a merged copy are removed with it.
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
