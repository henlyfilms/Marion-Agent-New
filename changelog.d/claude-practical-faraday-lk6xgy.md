### Added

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

### Fixed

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
