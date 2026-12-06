### Added

- When a local Ollama model is not in memory yet, the work card shows **Loading up the model…** until
  the model starts to answer.
- Work cards show a **Reporter** or **Builder** label. Reporter cards show the bot avatar and name.
  Builder cards show the provider logo.

### Fixed

- Turns without steps now show one work card from start to finish, with the real provider, model and
  elapsed time.
- The work card no longer flashes, changes into a plain indicator, or resets its timer while the
  answer streams. Your choice to open or close the steps stays the same.
- Local and custom endpoint turns show the endpoint name and model, and no cloud plan quota.
