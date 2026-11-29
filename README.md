# Marion Agent

Marion Agent is Henly's personal macOS app for a team of AI agents. Each agent has its own
workspace, chat, memories, skills, routines and Library. Daniel, the Chief Executor, coordinates the
team. Agents run on Claude Code, Codex and Gemini, and every action that needs consent waits for an
in-app approval card.

It is a personal app. It has no accounts, no billing, no telemetry, no mobile app and no joined
servers.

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

## Start here

1. Install the app: download the DMG of the
   [latest release](https://github.com/henlyfilms/Marion-Agent-New/releases/latest), open it and
   drag Marion Agent to Applications. At the first start, open System Settings › Privacy & Security
   and select Open Anyway.
2. Follow the first-start screens: connect Claude Code, Codex or Gemini, and allow the
   Microphone and Screen Recording when macOS asks.
3. Optional: import the old bots. Settings > Import, choose `marion-agent-bots-export.md`, read
   the dry run, then select Import.
4. Optional: webhook routines. Deploy the relay ([docs/webhooks.md](docs/webhooks.md)), then
   enter its URL and token in Settings > Connections > Webhook relay.

## Update

Select Check for updates in Settings › Updates or in the Marion Agent menu. When a new version is
found, select Download, then Restart to update. Turn on Download updates automatically to skip the
first step.

New versions come from the GitHub Releases of this repository. A version bump that reaches `main`
publishes a release; see [docs/RELEASING.md](docs/RELEASING.md).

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

To install, use the DMG of a release (see [Start here](#start-here)). To try a local build:

1. Install Bun 1.4.2, Node.js 24 and git, then clone this repository.
2. Run `bun install --frozen-lockfile`, then `bun run dist:mac`. The result is in `dist/`
   (`Marion Agent.app` and a DMG). It keeps its data in
   `~/Library/Application Support/Marion Agent Next`, apart from the old Marion Agent app.

`bun run dist:mac` gives the app an ad-hoc signature only. Such a copy cannot install a signed
update, and macOS can ask again for its permissions (Microphone, Screen Recording, Accessibility,
Keychain). Release builds are signed with the `Marion Agent Local` certificate
([docs/RELEASING.md](docs/RELEASING.md#signing-certificate)). To sign a local build with the same
certificate, run `bun run dist:release` with that certificate in the keychain.

## Data and network

All data stays on the Mac in the app's own data folder. The app talks only to the model providers,
pages that agents open, MCP servers that the owner adds, and the update feed. See
[PRIVACY.md](PRIVACY.md).

## License

Based on OpenBot; see NOTICE.

Copyright 2026 Synthetify Labs spółka z ograniczoną odpowiedzialnością.

Licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE). Personal, noncommercial use only.
See [NOTICE](NOTICE) for attribution and third-party notices. Marion Agent is not affiliated with or
endorsed by Synthetify Labs, OpenAI, Anthropic or Google.
