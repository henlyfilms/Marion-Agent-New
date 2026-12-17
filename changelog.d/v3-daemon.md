### Added

- On a Mac, Settings > App behavior has a new switch, Always run in the background. It is off at
  first. When it is on, Marion Agent starts when you sign in, with no window and no Dock icon.
  Routines, missions, webhooks, messages and the phone page keep working after you close the window
  or press Cmd+Q. To stop all of it, choose Quit Marion Agent Completely (Option-Cmd-Q) in the
  Marion Agent menu or in the menu bar.
- When macOS must allow the background start, Settings says so and has a button that opens Login
  Items.
- With Always run in the background on, a closed window keeps its page for 5 minutes, so it opens
  again at once. After that, Marion Agent frees the page and saves your typed text first. It keeps
  the page while a voice session, dictation or upload runs.
- With Always run in the background on, Quit Marion Agent Completely asks first when bots are working
  and says how many. With no work, it quits at once.
- When the last window of any kind closes (a chat window, the browser window or picture in picture
  too), the Dock icon goes away. A restart brings Marion Agent back with the window or with no
  window, the way it was.

### Changed

- On a Mac, the new switch replaces Launch Marion Agent at login. If that switch was on, it stays
  until you turn on the new one.
