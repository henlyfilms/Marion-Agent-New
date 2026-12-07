### Added

- Type / in the message box to see a list of commands and skills. Type to filter it, use the arrow
  keys to move, Enter to run, Tab to complete and Esc to close. The commands are /clear, /compact,
  /stop, /btw, /thread, /search, /model, /effort, /fast, /memory, /skills, /instructions, /routines,
  /settings, /usage, /attach, /screenshot, /voice, /teach and /marketplace. Each command gives a short
  message when it is done, or tells you why it cannot run now.
- /effort shows the effort levels and marks the current one. You can also type /effort high.
- Select a skill in the / list, or type /skill-name and a request, to send the request with that skill.

### Fixed

- When you stop a Builder, its card and the Sessions page now say "Stopped" with the time it stopped
  and the time it started. Before, a stopped Builder said "Done". A stopped step in the Builder
  activity list no longer counts as failed.
- Stop now also ends the shell commands that a bot runs in the background, and the bot does not start
  a new turn to report them. Before, a background command kept running after Stop.
- When you stop a bot's answer, the steps line under it says "Stopped after" and the time.
- A word after / that is not a command or skill is no longer sent to the bot by mistake. To send it
  as a message, press Esc and then Enter. A message such as "/clear the cache" is sent as a message
  and does not clear the chat.
