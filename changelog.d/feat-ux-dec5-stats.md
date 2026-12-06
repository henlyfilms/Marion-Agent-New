### Added

- Stats: click an agent to see its own stats. The view shows its providers and models with their
  share of tokens, how the work splits between chats with you, Reporter runs and Builder runs, and
  its turns, tokens, completion rate, active days, busiest day, peak hour, and first and last
  activity. Use the back arrow or Esc to go back, or Open chat to go to the chat. The range tabs
  stay above the agent view and update it.
- Settings › Agents and data › Providers › Show OpenCode. OpenCode is hidden by default.

### Changed

- OpenCode is hidden in provider lists and model pickers. Agents that already use OpenCode keep it
  and keep working. First-run setup still offers Start free with OpenCode.
- Stats: the Providers card is now first and sorts providers by their share of tokens. It shows
  OpenCode only when OpenCode has usage, and always shows Ollama. The Memory card is now last.
- Stats: threads that you start and branches of the main chat count as chat. Only threads that an
  agent or a routine starts count as Reporter runs. An agent's active days count the same days as
  the dashboard.
- Builder runs use your saved default model only when it is from the Builder's own provider.
  Claude Code and Codex now get your saved effort up to Max and Extra high, not only High.
