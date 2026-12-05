### Added

- Sessions page: see every agent chat, coder run and Claude cloud session in one list. Filter by
  Reporters, Builders or Cloud, by provider and by agent, and sort by most recent.
- Work cards show a context wheel (for example 312K / 1M) and a usage wheel for the whole run,
  subagents included.
- Stats page, like the Statistics view of the old app. Settings › Import › Import stats reads the
  old app's database, saves a copy of the stats in Downloads, and adds them to the page.
- Hands-off mode (⌘⇧H or the car button): talk with your main agent, hear its answers, and approve
  requests with big buttons.
- Dictation shortcut, ⌘⇧D by default. Change it in Settings › Shortcuts or Voice.
- Settings › General › Permissions › Allow all asks for the microphone, Accessibility, Screen
  Recording and Automation in one step.
- Universal skills have a "Universal" badge and their own group in skill lists.

### Changed

- The Keyboard settings tab is now Shortcuts.
- Marion Agent no longer keeps secrets or browser cookies in the macOS Keychain. Your saved sign-ins
  and secrets move over and are kept. **Allow the Keychain prompt one last time on the first start
  after this update.**
- Each release is signed with a certificate, so macOS can keep Mac access after updates.

### Fixed

- A Claude cloud session no longer fails on Claude Code's folder trust prompt after you approve it.
