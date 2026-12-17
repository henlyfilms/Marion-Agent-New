### Added

- Marion Code opens on a paired iPhone from the same Code button as on the Mac. You can read Builder threads as they
  change, send and steer, answer questions, approve or refuse commands, stop a run and see the changed files.
- Settings > Phone has a switch for Marion Code on the iPhone (on) and for the terminal on the iPhone (off).

### Security

- Marion Code on the iPhone goes through its own HTTPS port. Only a paired iPhone gets through, and "Unpair all" closes
  open connections at once. The key of Marion Code stays on the Mac.
- On the iPhone, Marion Code accepts only the actions the Builder needs. Settings, installs, source control and other
  changes to the Mac stay on the Mac, and a message that the Mac cannot read closes the connection.
- A removed iPhone can no longer send a request while Marion Code is starting.
- On the iPhone, Marion Code reads and lists files only inside your projects and their worktrees. A path outside, a
  link that leads outside or your home folder is refused.

### Fixed

- Marion Code on the iPhone works after Tailscale starts later than Marion Agent, without opening Settings on the Mac.
- On the iPhone, "Back to Marion Agent" and the thread title show in full, the terminal button is gone while the
  terminal is off, and Approve and Decline are easier to tap.
