# Full access and pull requests

## Full access

Settings > General > Permissions > Full access is one switch for the whole app. It is off by
default. The first-run step "Marion Agent might control your computer" also shows it.

When it is on:

- Each approval card resolves as approved at once, for every agent and routine: commands, file
  changes, permission requests, owner-only tools (`ask_coder`, `start_cloud_session`, Linux
  computer, agent deletion, browser profiles), MCP tool writes (Composio and others), MCP consent
  prompts, screen captures, coder folder approvals and the always-ask rules (`git push`, publish,
  send, delete outside the workspace).
- A card that waits when the switch turns on is approved.
- Every agent runs with full access to the Mac. A workspace-only agent runs as a full-access
  agent; its own setting does not change.
- Claude Code agent turns and coder runs use `bypassPermissions`. Codex threads use approval policy
  `never` with the `danger-full-access` sandbox, and Codex coder runs use
  `--dangerously-bypass-approvals-and-sandbox`. Gemini coder runs use `--approval-mode yolo`. ACP
  agents (Gemini chat agents included) keep their own mode; Marion Agent answers each of their
  permission requests at once.

These still ask the owner: vault and Link card fills, Marion credit holds, media generation choices
and phone feedback. The owner can stop each run. Secret redaction and the locked learning rules do
not change.

The switch is stored in `marion-full-access-v1.json` in the app data folder, apart from the
per-agent approval file. When the owner turns it off, each agent's own auto-approve and access
settings apply again, as they were.

## Pull requests

An agent can open a pull request from a folder that holds a GitHub clone. Its instructions tell it
to make a branch from the default branch, commit, push the branch and open the PR, and to give the
PR link in its answer. It gets these steps only when GitHub is connected or `gh` is installed.

Do one of these once:

- Settings > Connections > GitHub: sign in. Agents then get the GitHub MCP tools
  (`create_pull_request`), a git credential helper for `git push`, and a `gh` configuration with
  the same sign-in. Coder runs get the same git and `gh` settings.
- Or install the GitHub CLI and run `gh auth login` in Terminal.

Without Full access, `git push` and the PR tool ask on a card. With Full access, they run at once.
