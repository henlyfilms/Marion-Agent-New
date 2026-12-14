# Changelog

All notable changes to Marion Agent are recorded here. The project follows
[Semantic Versioning](https://semver.org/). Notes for the next release are in
[`changelog.d/`](changelog.d/README.md).

## [Unreleased]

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
