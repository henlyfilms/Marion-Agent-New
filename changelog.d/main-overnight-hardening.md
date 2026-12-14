### Fixed

- Gemini agents now wait for the quota reset when Google reports a spent quota in JSON form. Before,
  Marion Agent did not see that report as a usage limit, so each queued message failed in turn.
- A lead agent can now send work to teammates for as many rounds as it needs. Before, a teammate's
  result counted as one more step between agents, so the lead was refused after about 4 rounds.
- A long command with no output now runs for up to 3 hours before Marion Agent ends the turn. Before,
  Gemini ended it after 30 minutes and Claude and Codex after 60 minutes.
- After the Mac sleeps, Gemini turns continue. Before, the time asleep counted as silence, so a
  running turn could end at once.
- When a teammate's turn stops for a reason other than you, the agent that asked gets a note at once
  and can send the work again. Before, it waited for an answer that never came.

### Changed

- The Mac stays awake while agents work or wait for a quota reset, even when "Keep this computer
  awake" is off.
- Claude agents can run a foreground command for up to 3 hours. Before, the limit was 10 minutes.
