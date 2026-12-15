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
