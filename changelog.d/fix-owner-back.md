### Changed

- Learning asks you nothing anymore. Agents save what they learn from your chats by themselves, after each reply. The "Waiting for you" list, the approve, edit and reject buttons and the Learning row in the sidebar are gone.
- Settings > Learning > History also shows what an agent did not save, with the reason. Learning never saves text about security, permissions, passwords or payments, and it does not change items that you wrote.
- "Learn after every response" and "Weekly cleanup" are now on. Marion Agent turns them on one time; your later choice stays.
- Server settings > Memory > Skill learning is now Automatic or Off. The "Ask first" choice and its question card in the chat are gone; a server that had "Ask first" now uses Automatic. Old questions stay in the chat as plain history.

### Added

- `USER.md` and `MEMORY.md` in the folder of each agent show what the agent learned, between two markers. Your own text in these files does not change.

### Fixed

- Marion Agent now also finds plain headings such as "About the owner:" and "LESSONS LEARNED" when it splits `AGENTS.md`. Settings > Learning names each agent whose file stays in one part, and why.
- A mission tries a step again after a short provider or network problem, at 15, 45 and 120 seconds, and a cancel, a pause or a restart ends the wait.
- The Mac stays awake as soon as a mission starts, and can sleep as soon as it ends.
- Phone notifications to ntfy show titles with accents and other letters correctly. When a push service refuses a notification, the log has the reason.
- The switches in Settings > Learning change at once and no longer flicker. The answer to "Learn from this chat" shows in the row of that agent, and an error stays in view.
