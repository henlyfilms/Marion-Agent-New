# Mac verification checklist

These checks need a real Mac. A Linux cloud session cannot run them. Each phase of the rebuild adds
its items here. Tick an item only after you saw the result in the installed app.

## Packaging and install

- [ ] `bun run dist:mac` builds `Marion Agent.app` on Apple silicon.
- [ ] The app is signed with one stable identity, so macOS keeps the granted permissions after an
      update.
- [ ] The app installs to `/Applications` next to the old Marion Agent app. The two apps use separate
      data folders (`Marion Agent Next` and `Marion Agent`) and do not change each other's files.
- [ ] The first launch makes a fresh profile, asks for no sign-in, and shows no OpenBot name or logo.
- [ ] The app name in the menu bar, the Dock, the About panel and notifications is Marion Agent.

## Providers

- [ ] Claude Code runs a real turn in `auto` permission mode on `claude-opus-5-5` at Medium effort.
- [ ] Codex runs a real turn on `gpt-6.2-sol` at Medium effort.
- [ ] Gemini runs a real turn on `gemini-4-neon` at Medium effort.
- [ ] A sign-in problem shows the sign-in card for that provider only.
- [ ] Quit, Stop and an app update leave no provider process behind (`ps -ax | grep -E 'claude|codex|agy'`).

## Permissions and native features

- [ ] Microphone permission is asked once. Dictation works and stays with its chat when you switch
      chats.
- [ ] The recent screenshots picker (Cmd+Shift+S) shows the 3 newest screenshots and attaches one.
- [ ] Screen Recording and Accessibility permissions work for Computer Use.
- [ ] Native notifications show plain text and close when dismissed.
- [ ] Docker or Colima agent desktops start, show in the viewer, and sleep when idle.

## Recovery

- [ ] Close the lid during a turn, then open it: approved work resumes once and nothing runs twice.
- [ ] Turn Wi-Fi off during a turn, then on: the same result, and one deduplicated alert.
- [ ] A pending approval stays pending through a routine run and a message from another agent.

## Data

- [ ] Import the bot export: the counts match the export, and a second import changes nothing.
- [ ] Marion Life sync works with the key in the Keychain.
- [ ] The Composio sign-in flow connects an app.
