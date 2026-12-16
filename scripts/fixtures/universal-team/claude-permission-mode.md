---
name: Claude permission mode
description: Default permission mode, model, and effort settings for Claude Code.
---

1. Run Claude Code in `auto` mode so it handles permission decisions autonomously.
2. Never run Claude Code in `don't ask` mode unless the user explicitly instructs you to.
3. Use Claude Opus 5.5 at medium effort for all Claude Builders: provider `claude`, model `claude-opus-5-5`, effort `medium`. The model and effort that the owner names in chat win. Never use an older Opus id, such as `claude-opus-4-5`, on your own.
4. If Claude hits an action that genuinely requires user approval, have it pause and report the exact action/command needed back to the Bot.
5. Present that exact approval prompt to the user so they can approve it and unblock the work.
6. Never silently substitute another coding provider (e.g., Codex) when Claude is requested or blocked.
