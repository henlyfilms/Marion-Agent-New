### Added

- A Builder location selector next to the model and effort: **Local** runs Builders on this Mac,
  **Cloud** runs them on claude.ai. Each bot keeps its own choice. With Cloud, every Builder runs in
  the cloud, and Marion Agent never looks for a local folder.
- Each Builder work card shows a **Local** or **Cloud** badge.

### Fixed

- A bot no longer edits project code itself. It sends the change to a Builder and reviews the
  report.
