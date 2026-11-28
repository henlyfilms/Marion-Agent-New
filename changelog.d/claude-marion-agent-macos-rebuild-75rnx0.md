### Changed

- The app is now Marion Agent, a personal app for one owner on macOS.
- Settings > Models sets the default provider, and the default model and effort of Codex, Gemini
  and Claude. New agents follow these defaults at Medium effort; existing agents keep their own.
- Claude Code runs in auto permission mode. When it cannot decide on a tool call, an approval card
  shows the tool and its input.
- At a confirmed usage limit, an agent continues on the next provider: Codex, then Gemini, then
  Claude Sonnet. The chat shows the switch and the reset time.
- Gemini and other ACP providers stop with their child processes.

### Removed

- The mobile app, the browser extension, the web client, the account service and the chat-app
  bridges (Slack, Discord, Telegram, WhatsApp).
