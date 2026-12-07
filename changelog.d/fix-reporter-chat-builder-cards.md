### Changed

- Reporters now answer in plain chat. The Reporter work card is gone: while a bot works, the chat shows
  one short status line, and its progress notes appear as chat text. The usage rings stay on the chat
  bar. The "Show progress notes in chat" setting is removed, because the notes always show.
- Builder cards now show what the Builder does, like the Claude desktop app: its notes, grouped rows
  such as "Ran 3 commands, Read 2 files", and failed attempts. Select a row to see each step.
- Every Builder (Claude Code, Codex, Gemini) now gets the same Builder base rules, and the skills in
  ~/Marion/Builder Skills. Builder skills are separate from the bots' own (Reporter) skills.

### Fixed

- A bot no longer seems to stop for no reason: its answer shows after 6 seconds without new text,
  even while the turn is still open, and a Builder card updates within 1.5 seconds, also during a long
  command.
- A bot now starts Builders in one step, and Gemini bots no longer use their own hidden subagents for
  project work. Bots say in one or two sentences what they start before they wait.
- A Builder now runs the model you asked for. A name like "Opus 5.5" becomes claude-opus-5-5, and an
  id that is not a current model, such as claude-opus-4-5, is refused with the list of current models.
- The "Show agent steps" setting now opens the steps of teammates in channels; in a chat, select the
  steps line under an answer.
