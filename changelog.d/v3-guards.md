### Changed

- Marion Agent now also stops the shell commands of a Reporter that change a project folder, with
  Claude, Grok, Pi and other providers, and when the project does not use Git. A Reporter can still
  read and run read-only commands.
- Plan usage and the provider settings of a bot show the last values at once, then the new values.
  **Refresh** always waits for new usage.
- **Ask macOS** now also works for an app that is closed. Marion Agent opens the app in the
  background, asks, and closes it again.

### Fixed

- Pi no longer stops a run after the Mac sleeps or while a long tool still works.
- Threads of bots on Ollama, OpenCode and Antigravity now compact when the context is full.
- A compaction no longer fails because the Mac slept.
- Marion Agent now tells you to open it again after you turn on Screen Recording.
- A late context usage answer from Claude is now used.
