# Marion Agent

Marion Agent is Henly's personal macOS app for a team of AI agents. Each agent has its own
workspace, chat, memories, skills, routines and Library. Daniel, the Chief Executor, coordinates the
team. Agents run on Claude Code, Codex and Gemini, and every action that needs consent waits for an
in-app approval card.

It is a personal app. It has no accounts, no billing, no telemetry, no mobile app and no joined
servers. It is based on OpenBot 0.81.0 (see [License](#license)).

## What it does

- Agents with a one-word name, a short role label, an avatar with glow, instructions, and a provider,
  model and reasoning effort (Medium by default).
- Claude Code in `auto` permission mode, Codex and Gemini, with the owner's quota fallback only on a
  confirmed quota exhaustion.
- Queued, crash-safe turns that resume after sleep, a restart or a network loss, without duplicates.
- Approval cards and one "waiting on you" list. A declined approval never runs.
- Agent-to-agent messages, group chats, tasks and sub-agents, with hop limits.
- Per-agent and universal memories and skills, scheduled and event routines, and check-ins.
- Self-improvement: agents propose memories and skills from verified results and corrections, and
  the owner approves, edits, rejects or undoes each one.
- Voice dictation that stays with its chat, and a recent screenshots picker in the composer.
- Marion Life (tasks, projects, calendar) and Composio apps through MCP.
- An import path for the old Marion Agent bot export.

## Development

Requirements: Bun 1.4.2 and Node.js 24 (`.nvmrc`).

```bash
bun install --frozen-lockfile
bun run dev
```

`bun run dev` starts this worktree's app with its own profile. `bun run dev:stop` stops it.

Checks (Linux or macOS):

```bash
bun run check:migrations && bun run check:ui && bun run i18n:check && bun run lint
```

```bash
bun run typecheck:node && bun run typecheck:renderer
```

```bash
bun run test:desktop && bun run build && bun run verify:preload
```

Checks that need a real Mac are in [docs/mac-verification.md](docs/mac-verification.md).
Repository rules for coding agents are in [AGENTS.md](AGENTS.md).

## Package the app on the Mac

1. Install the dependencies: `bun install --frozen-lockfile`.
2. Build the app: `bun run dist:mac`. The result is in `dist/` (`Marion Agent.app` and a DMG).
3. Copy `Marion Agent.app` to `/Applications`. It keeps its data in
   `~/Library/Application Support/Marion Agent Next`, apart from the old Marion Agent app.

`bun run dist:mac` does not sign with a developer identity and does not notarize. On Apple silicon
the binaries get an ad-hoc signature only. macOS ties permissions (Microphone, Screen Recording,
Accessibility, Keychain) to the signature, so each new ad-hoc build can ask for them again.

To keep the permissions after an update, sign every build with one stable identity. A self-signed
code-signing certificate is enough for a personal app:

1. In Keychain Access, choose Certificate Assistant > Create a Certificate. Give it a name (for
   example `Marion Agent Local`), set Identity Type to Self Signed Root and Certificate Type to Code
   Signing.
2. Build with that identity (the same steps as `dist:mac`, with your identity):
   `bun run voice:prepare-runtime && bun run prepare:cua-driver && bun run build && bunx electron-builder --mac --config.mac.identity="Marion Agent Local" --config.mac.notarize=false`.
3. Use the same certificate for every later build. Do not delete it from the keychain.

## Data and network

All data stays on the Mac in the app's own data folder. The app talks only to the model providers,
pages that agents open, MCP servers that the owner adds, and the update feed. See
[PRIVACY.md](PRIVACY.md).

## License

Marion Agent is a modified version of OpenBot.

Copyright 2026 Synthetify Labs spółka z ograniczoną odpowiedzialnością.

Licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE). Personal, noncommercial use only.
See [NOTICE](NOTICE) for attribution and third-party notices. Marion Agent is not affiliated with or
endorsed by OpenBot, Synthetify Labs, OpenAI, Anthropic or Google.
