### Added

- Run Marion Code chats on another computer. Add the computer in Marion Code, Settings,
  Environments. Marion Agent puts its own server there through SSH and keeps it up to date.
  **The computer needs Linux (on Windows: Ubuntu in WSL with systemd), a current Node.js 22 or 24 and
  an SSH key from your Mac.** If something is missing, Marion Code says what to do.
- Sign in to Claude and Codex on that computer with one click. Your browser opens, you approve, and
  there is no code to copy.
- Move a chat to another computer and back between two replies. Pick the computer under the message box. The
  messages, project files, uncommitted changes, attachments and the memory of Claude or Codex go along.
  Files with passwords and files that Git ignores stay. Marion Code lists what stays behind.
- Start a new chat on another computer. Pick it under the message box, also when the project is only on
  your Mac. Your current files go along.
- Let a chat on another computer ask for a step that only works on a Mac. You see the full command in the
  chat, and it runs on your Mac only after you click "Allow once".
- Write a reply while the other computer is off. It waits on your Mac, also after a restart, and goes out
  once when the computer is back and Marion Code is open. You can edit or remove the last one that waits.
- Update the other computer without risk to your chats. Marion Code copies them first, and goes back to the
  version before if the new one does not start.

### Changed

- A chat that comes back from another computer cannot get more permissions than it had on your Mac. New
  settings for AI tools, such as `.claude/settings.json` and `.mcp.json`, are kept apart, and Marion Code tells
  you where they are.
- Going back to an older state of a chat now keeps files that can hold passwords, such as `.env`. Before, it
  could delete them or change them back.
- Before you go back to an older version of Marion Agent, move all chats back to your Mac. **Version 0.88 cannot
  reach chats on another computer, and it cannot open a chat that asked for a step on your Mac.**
