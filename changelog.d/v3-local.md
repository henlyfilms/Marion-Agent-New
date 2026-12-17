### Added

- Use a running Ollama on this Mac with no setup. Marion Agent finds it and lists its models. An
  endpoint that you saved yourself still comes first.
- Send a message to an agent on Ollama while it works. The agent reads it in the same turn.

### Changed

- High memory use now holds only new work on local models and Linux computers. Cloud models continue
  unless macOS is almost out of memory.
- Idle Ollama models leave memory after 90 seconds, or sooner when memory is high.

### Fixed

- End an Ollama turn with a clear error when Ollama stops responding. Before, the turn waited
  forever.
- Keep the tool results of an Ollama chat after Marion Agent restarts.
- An agent on Ollama can answer a request of another agent. Before, it asked for the send tool by its
  full name, and Marion Agent did not find it.
- An agent is deleted or restarted also when its provider process does not end. Before, the delete
  could wait forever.
- An Ollama Builder puts its files in its own folder. Before, it could write them in the folder of the
  bot that asked.
