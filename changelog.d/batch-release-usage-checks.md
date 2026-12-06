### Added

- Settings → Updates follows each GitHub release build from queued to building, with an expected
  finish time from recent builds. It then shows ready to install, failed, canceled, replaced by a
  newer build, or status unavailable.
- Marion Agent shows one desktop notice when a new version is ready to install. It does not show
  the notice again after a restart, and never for a canceled or replaced build.

### Fixed

- Agents no longer ask you each time they push a feature branch of a repository. A push to `main`,
  a release branch or a tag, a force push, a branch delete, and a push to an unknown address
  still ask you. GitHub deletes through `gh` now ask you too.
- The microphone menu of the dictation button now marks System default when the saved microphone
  is unplugged, and names unlabeled microphones in order.
- Long local dictation finishes sooner after you stop. Marion Agent no longer decodes the whole
  recording again: it reuses the text of each 30-second part that the live preview already
  decoded, and decodes only the new audio.
