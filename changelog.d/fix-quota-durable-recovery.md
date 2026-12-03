### Fixed

- Keep delegated requests and routine runs queued when Gemini reaches its quota. Include completed tool steps when the work resumes.
- Keep quota waits through a restart. Check provider usage before waking parked work.
- Show quota errors from coding tools and keep the Claude or Codex session for the next request.
- Check quota before starting a Builder with approved backups. After a restart, recover the task for review before repeating work.
- Keep a Builder's result through a shutdown. Restore the correct work card and avoid duplicate reports.
- Wait for complete quota readings before returning to a provider. If a Builder loses capacity during approval, check its authorized backups and request any needed approval.
- Save quota-blocked Builder requests across restarts. Recheck capacity at wake and verify folder access and approval before launching.
- Track the Reporter wake until the Builder starts or the wake ends. Show how to resume a request if the wake ends before launch.
