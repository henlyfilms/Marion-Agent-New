### Changed

- An Ollama Builder works directly with Ollama. It no longer needs OpenCode, and it runs while
  OpenCode is off in Settings. A thread from before starts a new session with its history.
- The Ollama provider in Marion Code has a "Context window" setting. Leave it blank to choose a
  size for the model and the memory of the computer. When the window is full, the history becomes
  shorter. Before, Ollama could cut the start of the history without a message.

### Fixed

- An Ollama Builder obeys the access mode of its thread. Without Full access, its file tools stay in
  the folders of the thread, and it asks before each command. Before, it did not get the mode.
