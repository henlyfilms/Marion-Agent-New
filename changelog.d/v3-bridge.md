### Added

- A bot can name the earlier Builder run that a follow-up continues when several Builders worked in separate copies of
  one folder.
- Marion Agent removes the separate copy and the branch of a Builder after its work is merged. It keeps every copy with
  work that is not merged or not committed. Files that Git ignores in a merged copy are removed with it.

### Changed

- Codex Builders use the compaction setting of the bot, as Claude Builders do.
- A Builder that continues an earlier thread gets the current tools, folders, and compaction setting of the bot.

### Fixed

- An Ollama Builder on this Mac waits for free memory before it starts, as a local chat does. It shows the memory
  notice with "Send anyway", starts by itself when memory is free, and does not hold up other Builders in the same folder.
- Marion Code starts again by itself after a crash. After five failed starts it stops and shows the reason.
- A Builder continues in the same thread after Marion Code or Marion Agent restarts, and its bot gets one report.
- A Builder no longer stops because the Mac was asleep or because it waits for your answer.
- Parallel Builders in separate copies keep their own threads, so a follow-up reaches the right one.
- When one of several Builders fails, the others continue. The bot that asked gets one answer that tells what finished
  and what did not.
- A bot that asked for Builder work gets its answer after a restart, also when the Builder was stopped or the chat is long.
  An answer that could not be sent is sent again, and it arrives once.
