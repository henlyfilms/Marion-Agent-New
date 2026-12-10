### Added

- Marion Code is now built into Marion Agent. Click the Marion Code button in the left rail or the
  Simple sidebar, or press Cmd+Shift+M (Ctrl+Shift+M), to switch between Marion Agent and Marion
  Code while keeping your Marion Code session warm.
- Work Cards now include a Marion Code shortcut button that switches straight to Marion Code and
  opens the run's project folder.
- Marion Code uses Marion Code branding, syncs Light and Dark appearance with Marion Agent, and adds
  motion-blur transitions across menus, dialogs, popovers, tabs, and buttons with no squeeze-in or
  zoom-in button click animations.

### Fixed

- Owner approval checks for `find ... -delete` and `find ... -exec rm` commands now inspect paths
  after leading `find` flags such as `-L`, `-H`, `-P`, and `-f` instead of treating them as inside
  the workspace.
- Phone access WebSocket connections now handle socket and send errors cleanly instead of risking an
  unhandled error event in the main process.
- Database integrity checks at startup now enforce a bounded execution timeout after the database
  host starts, preventing an indefinite hang on a damaged or locked file.
- Streaming delta retries now use capped exponential backoff on persistent SQLite storage errors.
- Startup recovery and runtime queries now reuse `readActiveTurnId`, indexed message columns, and
  cached SQLite statements, and usage report caching in the renderer is bounded.
