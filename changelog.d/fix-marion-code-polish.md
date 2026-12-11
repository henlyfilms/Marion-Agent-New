### Fixed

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
