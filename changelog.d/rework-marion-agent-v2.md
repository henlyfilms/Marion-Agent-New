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

### Changed

- Each Builder run is now a real Marion Code thread. You can open it, write in it and continue it from
  Marion Code. Before, Marion Code showed a Builder run but you could not write in it.
- "Open in Marion Code" now opens the exact Builder thread. Before, it opened only the folder.
- Full access now applies at once to Claude, Codex, Antigravity, OpenCode and Marion Code. Before, some
  agents still asked until a restart.
- An agent with the Builder role can change project files itself. Before, every Claude agent was
  refused, also with Full access on.
- When you turn a provider off in Settings, no Builder can run on it.

### Fixed

- A Builder on Gemini no longer fails with "spawn gemini ENOENT". It runs on Antigravity.
- A Builder that makes no progress for 20 minutes stops and frees its folder. Before, it could block the
  folder until a restart.
- When a Builder result cannot be saved, the work card shows the failure and the agent gets a report.
- "Back to Marion Agent" stays on the Marion Code page after the page loads.
