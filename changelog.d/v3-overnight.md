### Added

- Settings has a new switch, Wake this Mac for night routines. It is off at first. It shows if the Mac
  wakes before the next night routine and gives the command that sets the wake time. Marion Agent
  never asks for your Mac password.

### Changed

- On battery, the Mac can now sleep while bots work. Turn on Also on battery to keep it awake. The work
  goes on when the Mac wakes.
- When a mission reaches its deadline during a turn, its open questions and approvals close and never
  run. The turn can finish, and the bot then writes one final report.
- A mission card says when the bot could not write its final report.

### Fixed

- A mission goes on after a network or provider problem, a crash or a restart. It tries again with
  longer waits. Before, three such problems could block the mission.
- Missions, usage limit waits and routines start again at once after the Mac sleeps, each one time.
- A routine that skips missed runs no longer runs late after the Mac sleeps through its time.
- Work that waits for a usage limit no longer waits forever when the provider gives no reset time. After
  three checks, one waiting message tries the provider.
