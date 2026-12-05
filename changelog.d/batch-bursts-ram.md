### Added

- When an agent is busy, questions from other agents run in parallel task threads, up to a limit
  you set on the Stats page (2 by default). The running turn is never stopped. In queue mode your
  own messages can also run in parallel; in steer mode they still steer the running turn.
- Builder runs in the same folder take turns, so their edits never overlap. Runs in other folders
  still run at the same time.
- The Stats page has a live Memory card: used, total and free memory, memory pressure, and the
  memory of each loaded Ollama model.
- A slim strip above the chat shows when a local model is loaded or when new work waits for memory.
- A memory limit (85% by default, or high memory pressure) holds new work. Running work goes on.
  Held work starts again on its own when use falls to 75%, with nothing lost.

### Fixed

- A reply to another agent's question now reaches that agent when the question ran in a task
  thread.
