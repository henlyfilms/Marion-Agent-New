### Fixed

- Keep a copy of a settings file that cannot be read, beside the original with `.unreadable` in its
  name. Before, the next change replaced the file and its content was lost.
- Disconnect each phone at once when you reset the pairing. Before, a phone could still send requests
  for up to 30 seconds.
- Stop the recording of clicks and keys on the Mac when you stop a lesson before it is ready. Before,
  the recording could continue and add steps to the next lesson.
- Try the webhook relay again when it connects but does not answer. Before, it stayed on Connecting.
- Write a fatal error of a helper process to the log. Before, it could show an error window.
- Wait for an update that macOS still installs when you open Marion Agent. Before, the old version
  could start in the middle of the update.
- Give Computer Use the correct name of the app for its permission check.
- Keep a recorded task that has a very long scroll, more than 40 fields, more than 20 tabs or a
  control without a name. A step that cannot be recorded shows in the list. Before, the full recording
  was lost.
- Keep a mission in the list when the reason that it is blocked is very long. Before, it disappeared.
- Open the Learning settings when more than 50 skill changes wait for you, or when a skill is very
  long. The oldest 50 changes show first, and the next ones show after you decide.
- Open Marion Agent again when the install of a local build fails after it closed the app. The new
  copy is now complete before the app closes.

### Security

- Refuse phone requests with an address that cannot be read. Before, a phone that was not paired could
  cause an error in Marion Agent with such a request.
- Keep the private addresses of Marion Code closed to the phone in each spelling, also with capital
  letters or encoded characters.
