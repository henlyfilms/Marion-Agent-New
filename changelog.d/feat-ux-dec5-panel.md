### Added

- Simple mode now has the same side panel tabs as Advanced mode: Browser, Files, Threads, Agent
  settings and more. The Browser tab shows the live page in the side panel, so you can watch and use
  the browser in Simple mode.
- A new Linux computer tab in the side panel shows a live view of the agent's Linux computer. You can
  turn it on, start it, put it to sleep, and take control with your mouse and keyboard.
- A new Builder models tab in the side panel sets the default model and effort of Claude, Codex and
  Gemini. Settings > Models keeps the same controls.

### Fixed

- The side panel no longer goes blank. When the open tab has no content (for example after you
  switch agents, when a file preview fails, or while a pane loads), the panel shows the list of
  panes, a loading note, or an error with Try again.
- Builder runs now use the default model and effort of each provider from Settings > Models when the
  request names no model or effort. Before, Builder runs always used the built-in defaults.
- In Simple mode, a channel with the side panel open no longer pushes the panel past the window
  edge, and the channel header shows the side panel button.
