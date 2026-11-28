### Added

- Use your agents from your iPhone through Tailscale. The Mac app serves a phone web app on `127.0.0.1:47917`. Publish it to your own devices with `tailscale serve --bg 47917`, open it in Safari, and add it to the Home Screen. The Mac asks you to allow each phone one time and shows a code. See `docs/personal-web.md`.
- Talk to an agent hands-free from the phone app. Tap the waveform button in a chat: the phone listens, sends what you say, reads the reply aloud and listens again. When Safari refuses speech recognition, the Mac transcribes the question.
