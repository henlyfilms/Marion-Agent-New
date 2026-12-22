### Added

- Read a session from Claude, Claude Code, ChatGPT, Codex or Antigravity in full, with its plans,
  tool steps, files and answers. Before, you saw one block of plain text.
- Restore a deleted channel with the button in its chat or in the list of deleted channels in the
  sidebar. Before, Simple mode had no list of deleted channels.
- Find a model in every provider when you search the model list. Press Enter to pick the first one.

### Changed

- Continue a session of another app in Marion Code. Your reply opens a chat there with the full
  history, and the original session does not change. You do not turn on replies first.
- Show the real logos of Qwen and Muse, and readable names for local models, such as Qwen3.5 9B, in
  Marion Agent and Marion Code.
- Start each dialog and model list with the cursor in its first field.
- Use one text size in all fields and small buttons, and one edge for page titles, labels and status
  text.

### Fixed

- Name a local model in the memory bar only when Marion Agent or Marion Code uses it. Before, the bar
  blamed Marion Agent for a model that another app had loaded.
- Send a reply to a session one time when the connection stops. Before, the message could arrive
  twice.
- Keep the window in place when a hidden screen gets the focus. Before, the full window could move
  some pixels to the side.
- Keep Settings, Refresh and the prices on the screen in the smallest window. Before, the edge cut
  them off.
- Show an error under a field in red in the settings of an agent. Before, it had the gray color of a
  label.
- Fill the Cost by type bar when the total is less than $1. Before, the bar was a few dots.
- Click a button next to an open label. Before, the label could block the click.
- Keep the default provider that you choose. Before, a new custom endpoint replaced it.
- Let a ChatGPT agent with limited folders write when a link leads to one of its folders. Before, the
  newest Codex refused every command of that agent.
