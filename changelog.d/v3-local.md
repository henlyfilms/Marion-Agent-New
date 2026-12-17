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
