### Added

- When memory is high, the memory strip has a "Send anyway" button. It lets waiting work start now.
- Settings › General has a "Pause work when memory is high" switch. Turn it off to never hold new
  work because of memory.
- Sessions that bots run in Marion Agent show in Marion Code while they run.
- `bun run ship:local` builds Marion Agent on this Mac and installs it in Applications. A merge to
  `main` no longer starts a GitHub build.

### Changed

- Simple mode shows Tasks, Sessions and Code as one switch on one line.
- The light bulb button is now a gift button named "Changelog". It opens the full changelog
  directly.
- The "+" button of the side panel is now next to the tabs, not in the corner.
- Marion Code uses the same colors and theme as Marion Agent.
- The "Back to Marion Agent" button shows the Marion Agent logo.
- Marion Code opens at once. Marion Agent starts it in the background, so the "Starting Marion Code"
  screen is gone.

### Fixed

- Memory pauses new work only when macOS memory pressure is very high or a local model fills memory.
  Before, normal memory use of cloud bots paused all new work.
- You can drag the window by the memory strip at the top.
- A right-click no longer opens the inspector.
- Side panel tabs close smoothly. The other tabs slide into the space.
- The switch between Simple and Advanced mode fades smoothly. Before, the two layouts showed on top
  of each other.
- The sidebar no longer jumps while you resize it. Before, the role names of bots broke onto new
  lines.
- Panels no longer animate while you resize the window, so the window resize is smooth.
- In the bot avatar editor, the Glow and Stem switches have space from the edge, and the background
  is less transparent.
- In Marion Code, the chat box stays at the bottom, the "Marion Code" name sits on one line, and the
  header buttons show a hover state and respond to each click.
