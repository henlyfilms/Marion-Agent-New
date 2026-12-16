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
