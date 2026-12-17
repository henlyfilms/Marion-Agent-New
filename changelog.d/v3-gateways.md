### Added

- Messaging apps in Settings > Connections. You can let people that you allow send messages to one agent from Telegram, Slack, Discord, iMessage or mail. Each app is off until you turn it on. Each chat gets its own task, and the answer goes back to the same chat. Mail is read only: the agent does not send mail.
- Only senders that you allow get an answer. Other senders show as "Blocked", with an Allow button.
- A message from outside cannot approve a request or change a setting, and it cannot read your other chats or the memories of the agent.
- In these chats the agent has no shell, files, web, plugins or other tools, also with Full access. Only Codex, Claude and Ollama agents can answer them. When the agent moves to another provider, the app shows "Paused".
- The agent sees only its name, title and role and the messages of that chat. Your memories and other chats stay out of it.
- A Codex agent answers these chats in its own Codex process. Your global AGENTS.md, CLAUDE.md, skills, hooks and MCP servers stay out of them. Your Codex sign-in keeps working there.
- A mail starts a turn only when your mail server confirms the sender (DMARC, DKIM or SPF). Other mail shows as blocked, with the reason.
- A chat (group) that you allow lets each member of that chat write to the agent. Settings says so.
- Workflow outputs for Slack, Discord and Telegram send through these apps. When an app is off, the step shows that it failed and why.
- Only text goes to the agent. Files and pictures from these apps stay in the app.
