# Mac verification checklist

These checks need a real Mac. A Linux cloud session cannot run them. Each phase of the rebuild adds
its items here. Tick an item only after you saw the result in the installed app.

## Packaging and install

- [ ] `bun run dist:mac` builds `Marion Agent.app` on Apple silicon.
- [ ] The app is signed with one stable identity, so macOS keeps the granted permissions after an
      update.
- [ ] The app installs to `/Applications` next to the old Marion Agent app. The two apps use separate
      data folders (`Marion Agent Next` and `Marion Agent`) and do not change each other's files.
- [ ] The first launch makes a fresh profile, asks for no sign-in, and shows no Marion Agent name or logo.
- [ ] The app name in the menu bar, the Dock, the About panel and notifications is Marion Agent.
- [ ] `~/Library/Application Support/Marion Agent Next` holds the data, and new agent workspaces are
      in `~/Marion/Agents`.
- [ ] The `marion-agent://` scheme is registered (`open 'marion-agent://mcp-auth?state=x&code=y'`
      brings the app to the front), and an MCP server sign-in that needs the scheme completes.
- [ ] On a fresh, isolated Mac profile, start an ad-hoc build twice. There is no Keychain prompt.
      Check the permissions of the profile folder (0700) and the local key file (0600) without
      opening the key. Confirm that a test credential still works after the restart.

## Icons

The icons come from `appLogoSvg` in `packages/brand/src/app-logo-shape.ts`.
`bun scripts/generate-logo-color-icons.ts` writes `build/icon.svg`, the PNG files, the `.icns` file
and `build/macos/icon-production.iconset` (set `MARION_ICON_CHROMIUM` to a Chromium binary). These checks need a Mac:

- [ ] Rebuild the `.icns` with Apple's tool and compare:
      `iconutil -c icns build/macos/icon-production.iconset -o /tmp/marion.icns`. If it differs from
      `build/icon-production.icns` in Finder Get Info, copy it over and commit it.
- [ ] The Dock, Finder, Launchpad, the About panel and Cmd+Tab show the purple Marion berry on a
      dark rounded tile. Nothing shows the blue M or the OpenBot logo.
- [ ] The menu bar (tray) icon shows the berry with its eyes cut out and follows the light and dark
      menu bar.
- [ ] Settings > Logo color changes the Dock icon in a release build (Marionberry is the default).
- [ ] The DMG window shows the app icon and the Applications link.

## Themes

- [ ] Settings > Appearance offers System, Light, Soft and Dark. System follows the macOS setting.
- [ ] Soft shows warm-gray low-contrast colors. With Transparent window on, Soft uses the light
      vibrancy material, and the window background has no dark flash at launch.
- [ ] The accent (buttons, focus rings, text selection) is cobalt: `#2f6fed` in Light and Soft,
      `#6ea1ff` in Dark.
- [ ] Messages from another agent show the teal marker color.

## Sidebar and Usage

- [ ] In Simple mode, resize the window from 960 to 1440 pixels. At 80%, 100% and 125% interface
      size, the title shares the row with the Mac window buttons. All four controls work. Drag the
      title to move the window. The collapsed sidebar toggle sits below the Mac window buttons.
- [ ] Enter and leave full screen. The sidebar uses the space that the Mac buttons leave free.
      In Light, Soft and Dark, check the Usage icon and the pending count in both sidebar sizes.
- [ ] In each app, open Usage, change the chart, switch to Limits, leave and open Usage again.
      Overview opens with the chart choices you made. In Marion Agent, click Usage again to close it.

## Agent avatars

- [ ] Every agent shows a Marion berry with glow in the sidebar, the chat header, the empty chat and
      the agent dock. An agent from an older version shows a berry that comes from its id.
- [ ] A new agent gets the berry shape that you picked in the new agent form, with glow and a stem.
- [ ] The new agent form shows 22 shapes in two rows, each shape once.
- [ ] Agent settings > avatar > Marion berry shows 22 shapes. Picking one changes the berry
      everywhere. Glow can be turned off. Stem can be turned on, with 7 colors. A restart keeps each
      choice.
- [ ] Berries in the sidebar rows and pinned tiles are centered in their space and do not touch the
      name.
- [ ] Switching agents in the sidebar slides the selection from the old row to the new row. With
      Reduce motion on in macOS, the selection moves without the slide.

## Updates

- [ ] Settings > Updates checks `github.com/henlyfilms/Marion-Agent-New` releases. With no release,
      it shows no error loop.
- [ ] A found update downloads only when automatic download is on, and installs only after you
      confirm (no automatic install on quit).

## Providers and models

- [ ] Claude Code runs a real turn in `auto` permission mode on `claude-opus-5-6` at Medium effort.
- [ ] Codex runs a real turn on `gpt-6.3-astra` at Medium effort.
- [ ] Gemini runs a real turn on `gemini-4-neon` at Medium effort.
- [ ] A sign-in problem shows the sign-in card for that provider only.
- [ ] Quit, Stop and an app update leave no provider process behind (`ps -ax | grep -E 'claude|codex|agy'`).
- [ ] Settings > Models shows Codex as the default provider, and `gpt-6.3-astra`, `gemini-4-neon` and
      `claude-opus-5-6`, each at Medium. A change stays after a restart
      (`~/Library/Application Support/Marion Agent Next/marion-model-defaults-v1.json`).
- [ ] A new agent made in the form without a model change shows "Follows the default model" and "Effort: Medium, the default of this provider".
- [ ] An agent from before Phase 4 keeps its provider, model and effort, and shows "Use the default
      model" and "Use the default effort".
- [ ] Change the default effort while an agent works: the running turn keeps its effort, and the next
      turn uses the new effort.
- [ ] Ask an agent "set your effort to high" and "use the default effort again": it uses
      `update_profile`, and the settings panel shows the source change. Ask it to read the model
      defaults: it uses `model_defaults`.
- [ ] Real Claude auto mode: give a Claude agent with Workspace only access a task that runs a
      shell command. When the classifier cannot decide, an approval card shows the exact tool name
      and input. Allow runs the call; Decline denies it. A Full access agent with auto-approve on
      shows no card.
- [ ] Quota fallback notice: when Codex reports a real usage limit, the chat shows "… reached its
      usage limit (resets …). Switched to Gemini 4 Neon." and the next turn runs on Gemini at
      Medium. A network error (Wi-Fi off) does not switch the provider.
- [ ] When Codex, Gemini and Claude are all at their limits, the turn ends with one error that names
      each provider and its reset time, when known.
- [ ] Stop a Gemini (ACP) agent during a turn: `ps -ax | grep agy` shows no child process of it
      after 2 seconds.
- [ ] Gemini plan usage: with a Google sign-in, the sidebar shows a Gemini ring and the usage card
      lists each Gemini model group with its 5-hour and weekly limits. Compare them with `/usage` in
      the Antigravity CLI. With `WSL_DISTRO_NAME="Marion Agent"`, run the managed CLI
      (`bin/antigravity` of the Gemini runtime, not the editor's `antigravity` command) with
      `--gemini-dir=$HOME/.gemini --app-data-dir=antigravity-acp --mode plan --print /usage
      --output-format json` once. Confirm that it prints one JSON line with `command.data.groups`
      and sends no prompt to the model. With a saved Gemini API key,
      Gemini shows no ring and no error.
- [ ] With Gemini not installed, Settings > Models and agent settings show "Gemini 4 Neon", not
      `gemini-4-neon`.

## Approvals, team and check-ins

- [ ] Give a Full access agent with auto-approve on the task "run `git push`" in a test repository:
      an approval card shows; Decline stops the push. `ls` and `git status` run without a card.
- [ ] Ask a Claude agent (auto mode) to run `npm publish --dry-run`: a card shows (the classifier
      asks for every publish command, also a dry run). Ask it to read a file: no card.
- [ ] Ask an agent to send an email with a connected Gmail MCP server: a card shows for the send;
      listing messages shows no card.
- [ ] While an agent waits on an approval card, run a routine for it and send it a message from
      another agent: the card stays. Another agent's `interrupt_agent` is refused. Typed text in
      the chat does not answer the card.
- [ ] Click Allow twice fast on one card: the action runs once.
- [ ] Two agents that message each other in a loop stop after 8 hand-offs, or after 30 messages in
      10 minutes, with a clear tool error to the sender.
- [ ] Agent settings > Executive agent: the agent shows first in the sidebar with an "Executive"
      badge. Make a second agent the executive: the first loses the badge.
- [ ] Ask an agent to call `list_agents`: each agent has state, provider, model; the executive has
      `executive: true`. With `messagesFrom: ["Daniel"]`, only Daniel has `lastMessage`.
- [ ] Settings > Team: add, edit, lock and delete a universal memory. A new chat with any agent knows
      the fact. An agent cannot change a locked memory.
- [ ] Settings > Team: share a local skill. Every agent, and a new agent, has it installed.
- [ ] Make a routine "Check-in" for the executive at a time two minutes ahead. Chat with any agent
      first: the run shows "Skipped: the owner chatted in the last 20 minutes". Without a chat, the
      run happens, and with nothing to say the agent calls `routine_no_update` and sends nothing.
- [ ] Quit Marion Agent while a routine run waits on an approval card. Open it again: the run is
      not resumed, and the chat says the action did not run. Quit twice during one other routine
      run: it resumes at most twice.
- [ ] In a channel, a lead agent changes the task of a member that waits on an approval card: the
      card stays and the member's turn is not stopped. The owner's Stop still stops it.

## Screenshots, dictation and permissions

- [ ] Run `defaults write com.apple.screencapture location ~/Pictures/Shots`, then
      `killall SystemUIServer`. Take a screenshot. Cmd+Shift+S shows it first. Run
      `defaults delete com.apple.screencapture location`: the picker reads the Desktop again and shows
      only files named "Screenshot …" or "Screen Shot …".
- [ ] Cmd+Shift+S in a chat opens the picker with the 3 newest screenshots. Keys 1, 2 and 3 attach
      that screenshot; Enter attaches the newest. Cmd+Shift+S again closes the picker.
- [ ] The + menu > Recent screenshots opens the same picker. "Browse all" shows a grid of at most 60.
- [ ] A screenshot larger than 40 MB does not show. A link named "Screenshot x.png" that points to a
      file in another folder does not show and cannot be attached.
- [ ] A HEIC screenshot attaches as a JPEG picture.
- [ ] Start dictation in chat A, switch to chat B (and to a channel) while it records, stop it there:
      the text goes to the draft of chat A, not B. Do it again and switch while it transcribes.
- [ ] Quit and open Marion Agent: the draft of chat A keeps the dictated text.
- [ ] System Settings > Privacy & Security > Microphone: turn Marion Agent off. Start dictation: the
      card says that microphone access is blocked and "Open System Settings" opens that pane.
- [ ] Settings > Voice: remove the voice model, turn Wi-Fi off, start dictation: the card shows
      "Download voice model". Turn Wi-Fi on and click it: the model downloads.
- [ ] Record silence: the card says no speech was found, keeps the recording, and shows Retry and
      Discard.
- [ ] Kill the transcription helper process while it transcribes: the card shows Retry once. Kill it
      again on retry: Retry is hidden and only Discard shows.
- [ ] After a failed transcription, no audio file is in `~/Library/Application Support/Marion Agent`
      or in the logs.
- [ ] Screen Recording and Accessibility permissions work for Computer Use.
- [ ] Native notifications show plain text and close when dismissed.

## Marion Life, Composio and coders

- [ ] Settings > Connections: paste a real Marion Life key and click Test: it shows the tool count.
      The key file `marion-life-key.json` in the app data folder holds no readable key, and the logs
      hold no key.
- [ ] With Planner tools on, an agent calls `marion_life` `get_today`, `add_task` and
      `complete_task`. With the agent blocked in Marketplace > Apps > marion_life, it cannot.
- [ ] Remove the key: the `marion_life` server turns off. Paste a new key: running agents get the new
      key without a restart of the app.
- [ ] Session sync on: a finished Claude chat turn adds one waiting session. Sync now sends it, or
      shows "does not have this tool yet" while Marion Life has no `save_agent_sessions`.
- [ ] Delete an agent with Session sync on: one deleted agent waits in the outbox.
- [ ] Add Composio with its MCP URL and API key. A Composio read tool runs without a card; a send or
      create tool shows an approval card.
- [ ] `request_app_connection` shows a card that opens Settings > Connections.
- [ ] `ask_coder` with each of Claude, Codex and Gemini in a granted folder: the first run shows an
      approval card, the next run in the same folder does not, and the coder report comes to the
      chat. Check the real CLI flags on this Mac: `claude -p --permission-mode auto --effort`,
      `codex exec --json`, `gemini -p --approval-mode auto_edit --output-format json`.
- [ ] Sign out of Codex and call `ask_coder` with Codex: the tool fails with a clear error and no
      other provider runs.
- [ ] Two `ask_coder` runs in the same folder: both run, and the second card says "run 2 in this
      folder". A run of more than 30 minutes is not stopped.
- [ ] `start_cloud_session` with Finder's minimal PATH prefers the installed `claude` (for example
      `~/.local/bin/claude`) over the bundled one, and uses the same executable for the checks and
      the launch. It reads `claude auth status --json` and `claude auto-mode config` before the
      approval card. A signed-out CLI says to run `claude auth login`. A missing CLI, a CLI without
      `--cloud`, an unreachable repository or a mismatched origin gives an error before approval.
      A declined approval or a failed recheck starts no session.
- [ ] `start_cloud_session` with only `repo` (no folder) makes a fresh checkout under
      `~/Library/Application Support/Marion Agent Next/provider-state/cloud-checkouts/` with the
      GitHub connection, then launches from it. A private repository works when GitHub is connected
      in Settings > Connections.
- [ ] Owner-approved live launch: the claude.ai session runs in Auto mode with Opus 5.5 at Medium
      effort (check the session header on claude.ai).
- [ ] `ask_coder` with a folder path that is a symlink to a folder outside the agent's folders: the
      tool refuses it with "The owner has not given you this folder."
- [ ] After `start_cloud_session` shows the link, `ps -ax | grep 'claude --cloud'` shows no process
      after 10 seconds.

## Linux computers

- [ ] Without Docker: Settings > Linux computers says "Docker is not installed" and the agent tools
      fail with "Install Docker Desktop or Colima".
- [ ] With Colima stopped (`colima stop`): Settings says "not running"; a tool call fails with the
      start instruction. Repeat with Docker Desktop quit.
- [ ] With Colima (`colima start`) and with Docker Desktop: Build in Settings > Linux computers shows
      progress lines and ends with "ready". `docker image ls` lists `marion-agent-desktop:1`.
      `bun run docker:build` does the same from this repository with no cached layers.
- [ ] An agent with "Linux computer" off: `computer_screenshot` fails with "Your Linux computer is
      off" and no container starts.
- [ ] Turn it on in the agent settings > Linux computer. Ask the agent to run `echo ok` with
      `computer_shell`, take a screenshot and open `https://example.com` with `open_browser`. The
      Chromium window shows in the screenshot.
- [ ] `docker inspect marion-agent-<agentId>`: no `Privileged`, `CapDrop` ALL, `Memory` 2 GB,
      `NanoCpus` 2, no published ports, network `marion-agent-<agentId>`, mounts only the volume at
      `/workspace` and `<workspace>/Linux computer share` at `/share`. `docker exec ... env` shows no
      key of the Mac.
- [ ] Ask the agent to run `git push` in its computer: an approval card shows. Decline: nothing runs.
- [ ] A background job (`background: true`) returns the log and exit files; `tail` shows the output.
- [ ] The live view updates each second while it is open. Take control: a click, a key and the wheel
      act on the computer. Close the view and wait 6 seconds: control from the old view is refused.
- [ ] Hibernation: with "Always on" off, the container stops 20 minutes after the last tool call
      (`docker ps`). The next tool call starts it again, and the files in `/workspace` are still there.
      With "Always on" on, it keeps running.
- [ ] Quit Marion Agent with two computers running: `docker ps --filter label=marion-agent.computer=1`
      is empty after the quit. The volumes stay (`docker volume ls`).
- [ ] Delete the agent: its container and network go away, its volume stays and shows under
      "Disks of deleted agents". Delete disk asks first; after it, `docker volume ls` has no volume.
- [ ] `bun run test:linux-computer -- --build` on the Mac passes and writes
      `.marion-build/linux-computer-e2e/report.json` and `screen.jpg`.

## Learning

- [ ] Settings > Learning shows "Learn from chats", "Learn after every response" and "Weekly cleanup"
      on. There is no list of waiting changes, and the sidebar has no Learning row.
- [ ] Tell an agent "No, write dates as 28 Nov 2026" and wait for the turn to end. Within a minute
      History shows the change with Undo, and `USER.md` in the folder of the agent has it between
      the `marion:learned` markers. Nothing asks for an approval.
- [ ] Undo: the memory and the line in `USER.md` go away. Your own text in the file stays.
- [ ] Say "Remember that my sister is Ana": the memory is saved at once and History shows it.
- [ ] Ask an agent to remember a password or to change its approval rule: History shows "Not saved"
      with the reason.
- [ ] Turn Learning off for one agent in Settings > Learning > Agents: that agent learns nothing.
      "Learn from this chat" for another agent starts a review.
- [ ] Keep the same fact in two agents: after the next weekly cleanup, History shows "Share with the
      team". "Undo all" brings back the two copies.
- [ ] `sqlite3 ~/Library/Application\ Support/Marion\ Agent\ Next/learning.db "select status, count(*) from learning_proposals group by 1"`
      shows the counts, and no row holds a key or a password.

## Import of the old app

- [ ] Settings > Import > Choose file: the file dialog shows only `.md` files. Choose the bots
      export. The preview shows the agent, memory, skill and routine counts of the export header,
      the archived count, and the proposed changes, all on. A dry-run report is in
      `~/Library/Application Support/Marion Agent/import-reports/`.
- [ ] Select Import. Each agent of the export shows in the sidebar with its label, avatar, model,
      instructions (AGENTS.md), memories, skills and routines. The primary agent is the executive.
      One-time routines that already ran are off. The universal memory is locked. Settings > Models
      keeps `claude-opus-5-6` for Claude when the export has no Claude default.
- [ ] Import the same file again: the preview shows 0 to add and 0 to update, and nothing changes.
- [ ] Turn off one change (for example the short names) and import again: only those agents update,
      and no agent is duplicated. `marion-import-ledger-v1.json` is in the same folder.
- [ ] An agent with an integration in the export shows a note; nothing is connected.

## Stats import of the old app

- [ ] Quit the old Marion Agent app. Settings > Import > Import stats from the old app > Choose
      file: the dialog opens in `~/Library/Application Support/Marion Agent` with
      `marion-agent.db` selected, and accepts `.db` and `.json` files.
- [ ] Choose `marion-agent.db`. The result shows the agent, message and run counts, and a copy named
      `Marion Agent stats <date>.json` is in `~/Downloads`. The file has no message text, request
      text or key.
- [ ] After the import, the folder of the old app has the same files as before (no new
      `marion-agent.db-wal` or `-shm` file), and the old app still opens with all of its chats.
- [ ] With the old app running, the import still reads the newest messages.
- [ ] Import the same file again: it reports 0 new messages and 0 new runs. Import the `.json` copy:
      it also reports 0 new.
- [ ] The Stats page (rail) shows the streak, tokens, messages, the top agent, the daily chart
      (7 and 30 days) and the heatmap (All time), the agent list, providers and highlights. The
      totals for the old data match the Statistics dialog of the old app for the same timeframe.
- [ ] An old agent that the bots import brought in shows once, with the avatar of the new agent,
      and its counts include the new chats. An old agent that was not imported shows with its old
      name, avatar and the "Old app" badge.
- [ ] The page looks right in Light, Soft and Dark, and at half the width of a laptop screen. The
      bars, meters and cards animate in once, and Reduce motion turns the animation off.

## Recovery and outages

- [ ] Close the lid during a turn, then open it: approved work resumes once and nothing runs twice.
- [ ] Turn Wi-Fi off during a turn, then on: the same result, and one deduplicated alert.
- [ ] Turn Wi-Fi off for a minute, then on: one "offline" notice and one "back online" notice.
      Close the lid for 2 minutes: one "woke" notice, then "back online" after the next finished turn.

## Always run in the background

Do these checks with the installed, signed app. The tests use a fake for the macOS calls and never
register a real service.

- [ ] Settings > App behavior shows "Always run in the background" off, and no "Launch Marion Agent at
      login" switch (it shows only if it was on before). Turn the switch on: macOS shows the "Background
      Items Added" notice, and System Settings > General > Login Items lists Marion Agent under "Allow
      in the Background".
- [ ] If macOS asks for approval, Settings shows the status line and "Open Login Items". The button
      opens the Login Items pane. Allow Marion Agent there and go back: the status line goes away.
- [ ] `launchctl print gui/$(id -u)/app.marion.agent.next.background` shows the service with
      `BundleProgram` in `Marion Agent.app` and the `--marion-background` argument.
- [ ] Sign out and in again (or restart the Mac): Marion Agent starts with no window, no Dock icon and
      no focus change. The menu bar icon shows. A routine that was due while the Mac was off runs once.
- [ ] With no window open: a routine runs at its time, a mission takes its next step, a webhook test
      gets `202` and a run, the phone page answers, and a messaging gateway starts.
- [ ] Before the first window opens, Activity Monitor shows Marion Agent with at most one small
      "Marion Agent Helper (Renderer)" process (about 60 MB, an empty Chromium spare process). The
      whole app uses about 400 to 600 MB, not the 2.5 GB it uses with the window open.
- [ ] Click the Dock or Finder icon, open a `marion-agent://` link and click a notification: each one
      opens the window in the same process (same PID in Activity Monitor), with the Dock icon.
- [ ] Close the window, then press Cmd+Q: the Dock icon goes away and the menu bar icon stays. The
      menu item says "Close and Keep Running", and Settings does not show "Hold ⌘Q to quit". Reopen
      within 5 minutes: the window shows at once, with the text you typed. Close it for more than 5
      minutes: Activity Monitor shows less memory, and the typed text is still there when it opens.
- [ ] Start a mission, then choose Quit Marion Agent Completely: a question names how many bots work.
      Cancel keeps it running. With no work, it quits at once. Shut down the Mac while a bot works:
      the shutdown does not wait for a question.
- [ ] Open the window after a sign-in start, then restart Marion Agent from the update or the idle
      restart: it comes back with the window. Do the same with the window closed: it comes back with
      no window. "Quit Marion Agent Completely" (Option-Cmd-Q) stops the
      process, and macOS does not start it again until the next sign-in.
- [ ] Sign out and in, so launchd starts Marion Agent. Then force quit it in Activity Monitor: macOS
      starts it again after about 60 seconds, once. Open Marion Agent from Finder instead and force
      quit it: macOS does not start it again until the next sign-in (launchd did not start it). A crash loop at start stops after three tries with a notification, and macOS does
      not start it again.
- [ ] Install an update while only the background process runs and no mission or turn is active:
      the app reopens in the background (no window). Move the app to another folder, then back: the
      next start registers the service again. Delete the app: Login Items no longer lists it after
      the next sign-in.
- [ ] Start in Safe Mode: the service does not start, and the next normal start works.
- [ ] Fast user switching to another account and back: the background process of the first user
      keeps running, and the second user has none.
- [ ] Sign in with a locked login keychain (for example after a password change): the background
      start waits, and the saved provider keys still work after the keychain unlocks. No key is lost.
- [ ] Turn the switch off: Login Items no longer lists Marion Agent, and `launchctl print` finds no
      service.

## Webhook relay

- [ ] Deploy the relay with `bunx wrangler deploy` (see [webhooks](webhooks.md)), add its URL and token
      in Settings > Connections > Webhook relay: the status shows Connected and Test keeps it
      Connected. A wrong token shows "The relay refused the token".
- [ ] A webhook routine shows its relay URL. Remove the relay: the URL changes to the "No webhook
      relay" note. Add the relay again: the same URL comes back.
- [ ] Send the Node example from the docs to the URL: `202` and a run starts. A GitHub webhook with
      the routine's sender secret: the GitHub ping shows a green check and a push or pull request
      shows in the routine history.
- [ ] Close the lid for 2 minutes, then open it: the relay status is Connected again within a few
      seconds, and a new request gets `202`.
- [ ] Turn Wi-Fi off for a minute, then on: the relay reconnects without a restart. While Wi-Fi is
      off, the relay answers `503`.
- [ ] Connect a second Marion Agent (for example `bun run dev`) with the same relay and token: the
      log of the first app says that another Marion Agent connected, and it tries again once a
      minute. Remove the relay from the second app: the first app is Connected again.

## In-app updates

The Release workflow runs `bun run test:mac-update-install` on a macOS runner for a pull request
that changes the release path: a copy of the app checks a local feed, downloads a newer ZIP,
restarts and is replaced. These checks stay for the owner's Mac:

- [ ] Install a release from its DMG. System Settings › Privacy & Security › Open Anyway starts it.
      The data, agents and chats of the earlier copy are there.
- [ ] After the next merge, Settings › Updates › Check for updates shows the new version.
      Download, then Restart to update: the app restarts on the new version.
- [ ] After that update, macOS does not ask again for the Microphone or Screen Recording.
- [ ] The first start of the release with the Keychain change asks one time for the "Marion Agent
      Safe Storage" item (the dialog names the `security` tool). Allow it. Provider keys, MCP sign-ins
      and browser sign-ins still work. `legacy-safe-storage.key` and `secret-storage.key` are in the
      app data folder with mode 600.
- [ ] The next update asks for no Keychain password.
- [ ] `codesign -dvv "/Applications/Marion Agent.app"` shows `Authority=Marion Agent Local Signer`.
      After one more update, macOS keeps Microphone, Screen Recording, Accessibility and Automation.
- [ ] Settings › General › Permissions › Allow all asks for each Mac access in turn. A blocked item
      shows "Open System Settings", which opens its pane.
- [ ] Settings › General › Mac permissions and signing: each row shows a real state, Check again
      shows no macOS dialog, and Settings opens the correct pane.
- [ ] With an external drive connected, Removable Volumes names the drive and its state.
- [ ] With DaVinci Resolve open, its row shows the version after you select Ask macOS.

## Privacy and copy

- [ ] Open the Marketplace (Apps, Agents, Skills) with a network monitor (Little Snitch or
      `nettop -m route`): Marion Agent makes no request to an icon or logo host. Catalog apps show a
      neutral icon.
- [ ] Settings has no "server", "members", "invite", "phone" or "browser extension" text, and no
      "Local server settings" link. Settings > Agents and data opens providers, agent defaults,
      memory, vault, storage, import and transfer.

## Owner fixes (2026-11-30)

- [ ] Add a folder under `~/Desktop` in an agent's Folders. macOS asks once to let Marion Agent use
      the Desktop folder. After you allow it, the agent works in the folder and does not ask to add
      it again. If you deny it, the agent says to allow it in System Settings > Privacy & Security.
- [ ] The traffic lights do not cover the back and forward buttons at the top left, in a wide and a
      narrow window, with the sidebar open and compact.

## Full access and pull requests

- [ ] Settings > General > Permissions > Full access is off on a new install. Turn it on: the
      sidebar footer shows "Full access", and a click on it opens the setting.
- [ ] With Full access on, ask a workspace-only agent to write a file in `~/Downloads` and to run
      `git push`. No approval card shows, and both work.
- [ ] With Full access on, a Claude Code agent and an `ask_coder` run do not stop for a permission
      prompt. `ps -o command= -p <pid>` of the coder run shows `--permission-mode
      bypassPermissions`. A Codex coder run shows `--dangerously-bypass-approvals-and-sandbox`.
- [ ] With a card open (for example from `gh release create`), turn on Full access: the card goes
      away and the run continues.
- [ ] A card fill from the vault still shows a card with Full access on.
- [ ] The stop button stops a run with Full access on.
- [ ] Turn Full access off: each agent's own auto-approve and access settings are as before, and
      the next `git push` shows a card again.
- [ ] First run: the "Marion Agent might control your computer" step shows the Full access switch.
- [ ] Connect GitHub in Settings > Connections, or run `gh auth login` once in Terminal. In a folder
      with a GitHub clone, ask an agent "open a PR for this". It makes a branch, commits, pushes and
      opens the PR, and its answer has the PR link. With Full access on, no card shows.

## Hands-off mode

- [ ] Press Cmd+Shift+H, or the car button in the chat header. The full window view opens on the
      main agent. Say a request: the state goes Listening, Thinking, Speaking, then Listening again.
- [ ] While the agent speaks through the Mac speakers, the open microphone does not send the agent's
      own words as an owner message.
- [ ] Talk over a reply: the reading stops and the new words are sent.
- [ ] An approval from the main agent or an agent it sent work to is read aloud once and shows big
      Allow and Deny buttons. Voice does not approve it.
- [ ] Lock the screen during a reply, then unlock: the mode is still there or shows Not connected.
- [ ] Exit (or Esc) shows the normal chat with the full history.

## Memory guard and parallel replies

- [ ] Open Stats. The Memory card shows used, total and free memory that match Activity Monitor >
      Memory within a few percent, and it updates about every 5 seconds.
- [ ] `sysctl -n kern.memorystatus_vm_pressure_level` prints 1, 2 or 4. The card shows Normal, High
      or Very high to match.
- [ ] With Ollama running, `ollama run qwen3:8b` once. The card lists the model with the size that
      `ollama ps` shows, and a slim strip above the chat names it. Quit Ollama: the card says Ollama
      is not running and the strip goes away.
- [ ] Set "Pause new work at" to 70% with use above 70%. The strip says new work waits. Send a
      message: it stays queued and the running turn goes on. Set it back to 85%: the queued message
      runs once.
- [ ] While an agent runs a long turn, have two other agents ask it questions. Each question runs
      in its own task thread, each asker gets one reply, and the long turn is not stopped.

## Release build tracking and dictation finish time

- [ ] Merge a change to `main`. Settings > Updates shows the build as queued, then building with a
      "Usually ready by" time. When the build finishes, it shows "New update ready to install", and
      macOS shows one Marion Agent notice for the new version. Quit and open the app: no second
      notice comes for the same version.
- [ ] Push twice fast so that GitHub cancels the first Release run. Settings > Updates shows the
      newer build, or "Update build replaced". It never shows "failed", and no notice comes.
- [ ] Run `bun scripts/voice-host-bench.ts` with Parakeet Unified EN 0.6B before and after commit
      "Reuse decoded parts" (cold and warm, short and extended clips). Then dictate for two minutes
      in the app and compare the time from stop to the final text.

## Phone access over Tailscale

- [ ] With Tailscale connected, open Settings > Connections > Phone access. It is on by default after
      the update. The section shows
      "Ready" and a code. `tailscale serve status` lists port 10443 for `127.0.0.1:8791`.
- [ ] On the iPhone (Tailscale on), scan the code. Marion Agent opens in Safari. Share > Add to Home
      Screen, then open it from the Home Screen. It opens without a second pairing.
- [ ] Send a message from the iPhone. The Mac window shows it, and the reply streams on both.
- [ ] Attach a photo larger than 8 MB and send it. Check that it opens on the Mac. Interrupt a
      second upload, reconnect and send another photo. Check that the new message arrives once.
- [ ] Lock the iPhone for a minute, then open the app again. It reconnects and shows new messages.
- [ ] Click "Unpair all". The iPhone shows the pairing page.
- [ ] Turn phone access off. `tailscale serve status` no longer lists port 10443.
- [ ] With phone access on, `tailscale serve status` also lists port 10445 for `127.0.0.1:8792`.
- [ ] On the iPhone, tap Code. Marion Code opens and fills the screen. The back arrow at the top left
      and "Back to Marion Agent" in the thread list go back to Marion Agent.
- [ ] Start a Builder on the Mac. On the iPhone, the thread updates while it works. Send, steer,
      approve, refuse and stop from the iPhone, and type with the keyboard open.
- [ ] Lock the iPhone for a minute, or change from Wi-Fi to mobile data, then open it again. Marion
      Code reconnects.
- [ ] In Settings > Phone, turn off "Marion Code on the iPhone". The iPhone shows that it is off.
      Turn it on again. Marion Code opens without a reload.
- [ ] Click "Unpair all" while Marion Code is open on the iPhone. It stops at once and asks for a
      new pairing.

## Select All in the side-panel file preview

- [ ] Open a text file in the side panel, click inside it and press Cmd+A. Only the file text is
      selected. Edit > Select All does the same. In the message box, Cmd+A still selects only the
      draft.

## Marion Code workspace

- [ ] Click the Marion Code button in the left rail (or press Cmd+Shift+M). Marion Code opens with a
      smooth motion-blur slide, auto-signs in with no pairing prompt, and shows "Marion Code"
      branding with no "T3 Code" or "T3 Connect" text.
- [ ] Click the Marion Code button again (or press Cmd+Shift+M from inside Marion Code). Marion
      Agent returns smoothly, and switching back to Marion Code keeps the open thread warm.
- [ ] Switch between Light, Soft and Dark themes in Marion Agent. Marion Code updates its theme to
      match.
- [ ] On a Builder Work Card in chat or a task, click "Marion Code". Marion Agent switches to Marion
      Code and opens that project folder directly.
- [ ] Click "Add project" inside Marion Code. The native macOS folder picker opens and adds the
      selected folder.
- [ ] Open menus, popovers, dialogs, and tabs inside Marion Code, and click buttons. All transitions
      use smooth motion-blur fades and glides with no squeeze-in or zoom-in scale animations.
- [ ] In a packaged macOS `.app` build (`bun run dist:mac`), Marion Code starts through
      `utilityProcess.fork` with `runAsNode: false`, stores data under
      `~/Library/Application Support/Marion Agent Next/marion-code`, and leaves no orphan server
      process after quitting Marion Agent.
- [ ] Open the installed app from the Dock. Marion Code starts, and Codex and Claude show as set up.
- [ ] Run `bun scripts/marion-code-e2e.ts "--runtime-root=dist/mac-arm64/Marion Agent.app/Contents/Resources/marion-code"`
      after a package build. It starts the packaged server with Electron's Node from a copy outside
      the repository, so a package that the app needs but the build left out makes it fail.
- [ ] In Marion Code, click Restart on an error card. The server restarts without an "already
      running" error.
- [ ] In Simple mode, open and close Marion Code. No black bar stays at the top of the window, and
      the Back button does not cover the window buttons or Marion Code controls.
- [ ] In Simple mode, collapse and expand the sidebar, then open the side panel. The message box
      fills the chat column each time.

## Sleep, wake and night work

Never run `pmset schedule`, `pmset repeat` or `sudo` from a test. The owner runs the command.

- [ ] On battery, with Settings > App behavior > Also on battery off, the Mac sleeps while a bot works
      (`pmset -g assertions` lists no assertion from Marion Agent). With the setting on, or on power,
      the assertion is there.
- [ ] Sleep the Mac over the time of a routine with the skip rule and of one with the run-once rule.
      After the wake, the first one is missed in its history and the second one runs one time.
- [ ] A mission that waited for its next turn before the sleep starts that turn after the wake, one time.
- [ ] Settings > App behavior > Wake this Mac for night routines is off in a new profile. With a night
      routine and the Mac on power, it shows a `sudo pmset repeat wakeorpoweron` command that wakes the
      Mac 5 minutes before the routine.
- [ ] After the owner runs that command in Terminal, Check again says that this Mac wakes before the
      routine, and the Mac wakes at that time with the lid open and on power.

## Steps on the Mac for bots on another computer

- [ ] Ask a bot on the other computer for a step that needs macOS, such as `sw_vers`. The card shows in the
      Mac window, also with a different computer selected. "Allow once" runs it, and the bot continues with
      the result.
- [ ] Close the app on the Mac, ask for a step, then open the app. The card appears after the link is ready.
- [ ] Quit the app while `sleep 300` runs as a step. No `sleep` process stays, and the bot gets a result that
      says that the end is not known.
- [ ] Set "Do without" for the computer. In the next message, the bot says that no Mac is available.
- [ ] Open the same card on the iPhone. It has no buttons.
