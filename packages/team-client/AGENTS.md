# `packages/team-client`

`@marion/team-client` holds logic with no platform code that main, the backend and the UI share, so
that all of them give the same answer: routine schedules and calendars, Dynamic Island state,
notifications, plan limits, profile stats and load recovery. The host fires routine runs with the same
`routine-schedule.ts` that draws the calendar. The name is old: there is no Team API client here.

- Keep the code independent of Electron, Node and the DOM. Pass platform objects in as arguments.
- There is no barrel. Each module has its own subpath in `package.json`; add one for a new module.
- Do not log tokens or message bodies.
