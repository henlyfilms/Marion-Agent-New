### Fixed

- Codex and Gemini Builders now get the same rule as Claude Code: wait for every subagent and do not
  start background work. When a Codex Builder exits while a subagent or a shell command still runs,
  its report says so, so a bot does not report unfinished work as done.
- Builder runs in the same folder now run one at a time, in order. A new run waits for the earlier
  run instead of editing the same files at the same time.
- A bot stays marked as working after its own turn ends while its Builder or a background subagent
  still runs, and the mark clears when they finish.
- Marion Agent compacts a chat automatically at most once, also after a restart. The automatic
  compaction now starts at 120K tokens (or 80% of a smaller window). Marion Agent suggests a
  checkpoint from 75K tokens, a new chat from 100K tokens, and after the compaction asks you to check
  the live Git state and files before you trust older details. Builder sessions are never compacted
  automatically.
