### Fixed

- An Antigravity Builder starts in the installed app. Before, each run failed with "Failed to open
  antigravity provider session", and Settings still showed Antigravity as ready.
- An Antigravity Builder gets the Marion Code tools in the installed app, such as handing work to
  another Builder.
- Marion Code deletes a worktree in the installed app. Before, it showed "failed to delete" and
  left the folder behind, also after a run that could not start.
- In the installed app, Marion Code reads the text of Word, Excel, PowerPoint and other documents
  that you attach to a thread. Before, the agent got only the file path.
- In the installed app, you can continue a Claude thread by hand, and fork a Claude thread that uses
  a second Claude account. Before, this failed with "Claude Agent SDK query failed."
- Peer links in Marion Code find computers by name in the installed app.

### Changed

- Device support in Marion Code needs Node.js on the computer when it runs inside Marion Agent. If
  Node.js is missing, Marion Code says so.
- Managed Codex sign-in in Marion Code says that it is not available inside Marion Agent. Use a
  Codex account that signs in with the Codex CLI.
