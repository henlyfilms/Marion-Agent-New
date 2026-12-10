### Fixed

- Marion Code now starts in the installed app. The update before this one left out the files that
  its server needs, so it showed "Marion Code could not start".
- Restart in Marion Code now waits for the old server to stop, so it no longer fails with "already
  running".
- Marion Code finds `codex` and `claude` from your login shell, so it can use them when you open
  Marion Agent from the Dock or Finder.
- Marion Code no longer adds its own install folder as a project named "server".
- Marion Code now starts new threads in Auto mode, not Full access, and uses Codex GPT-6.2 Sol at
  Medium effort by default.
- Cmd+Shift+M inside Marion Code now goes back to Marion Agent.
- After you used Marion Code once, a black bar no longer pushes the window down.
- In Simple mode, the "Back to Marion Agent" button sits in its own top bar and no longer covers
  Marion Code controls or the window buttons.
- The Marion Code button in the Simple sidebar has its own row and no longer covers the bot list.
- In Simple mode, the message box and chat now fill the space when you open or close the sidebar or
  the side panel.
