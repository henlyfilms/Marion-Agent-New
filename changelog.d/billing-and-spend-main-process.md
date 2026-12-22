### Fixed

- Keep a copy of a settings file that cannot be read, beside the original with `.unreadable` in its
  name. Before, the next change replaced the file and its content was lost.
- Disconnect each phone at once when you reset the pairing. Before, a phone could still send requests
  for up to 30 seconds.
- Stop the recording of clicks and keys on the Mac when you stop a lesson before it is ready. Before,
  the recording could continue and add steps to the next lesson.
- Try the webhook relay again when it connects but does not answer. Before, it stayed on Connecting.
- Write a fatal error of a helper process to the log. Before, it could show an error window.

### Security

- Refuse phone requests with an address that cannot be read. Before, a phone that was not paired could
  cause an error in Marion Agent with such a request.
- Keep the private addresses of Marion Code closed to the phone in each spelling, also with capital
  letters or encoded characters.
