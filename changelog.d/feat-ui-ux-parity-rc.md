### Added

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

### Changed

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

### Fixed

- Price Claude Fable 5.2 in Usage. Before, its tokens showed as not priced.
- Show the Daily cost tooltip only on days with usage, and stop it from sticking to one day after a click.
- Space the Stats daily bars evenly on whole pixels, and show a day's numbers only when you point at a day with activity.
- Stop a blue focus ring from showing when you click a chart, button, tab or menu item. The ring still shows when you use Tab.

- Open recent screenshots with Cmd+Shift+S from any place in the window, also just after the app starts.
- Tell headless Claude Code coder runs to wait for their subagents and not to start background tasks. The coder report now names each subagent that did not finish.
- Stop Chrome from opening the Antigravity sign-in page on its own. Background Gemini usage checks and Gemini sessions can no longer open a browser.
- Stop macOS from asking about the Photos or Music library. Storage scans skip your home folder, Photos and other media libraries, Music, Movies, Mail and Messages, and the screenshots folder can never be one of them.

- Show notes in What's new for each release. Before, What's new was empty for 0.81.12.
