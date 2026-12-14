### Fixed

- Gemini agents now wait for the quota reset when Google reports a spent quota in JSON form. Before,
  Marion Agent did not see that report as a usage limit, so each queued message failed in turn.
