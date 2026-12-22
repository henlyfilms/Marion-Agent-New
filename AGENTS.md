# Repository guidance

Marion Agent is a personal desktop app for one owner (Henly) on macOS. It runs a team of AI agents
("bots" in the UI) with their own workspaces, memories, skills, routines and approvals. It started as
a fork of OpenBot 0.81.0. It is not a public product: there are no accounts, no billing, no
telemetry, no native mobile app and no joined servers. Phone access serves the same UI to the
owner's iPhone over their own Tailscale network.

## Communication

Use ASD-STE100 Simplified Technical English for all text you write: questions, updates,
explanations, final answers, commit messages, PR descriptions, and review comments. Be as concise as
possible. Put the bottom line first. Keep quotations, code, commands, paths, identifiers, and
required technical terms unchanged.

When a step does not need the owner's input, keep going. Stop and ask only when you cannot continue
without the owner, or before anything destructive: deleting user data, force-pushing, or changing
anything outside this repository.

For work with more than a few steps, keep a checklist in `TASKS.md` at the worktree root (git
ignores it). Tick each item when it is done, and add new items that you find.

Mark each claim that you could not confirm, and say where you looked. Claim a result only from real
tool or command output.

## Non-negotiable

- **Migrations are irreversible.** No backup of the database is made before an upgrade. Preserve all
  user data and support every shipped source schema. Never assume a backup exists.
- **Keep the renderer-to-main trust boundary:** Electron sandboxing, context isolation, navigation
  policy, IPC sender validation, the page preload of browser tabs, and their tests.
- **Redact secrets** on every log, export, and send path, including diagnostics. Never print, log or
  commit a key, token, cookie or `.env` file.
- **Never bypass an approval**, unless the owner turned on Full access in Settings. An action that
  needs the owner's consent pauses and shows the exact request as an in-app card. A declined,
  stopped or expired approval never runs. Only a real owner message supersedes a pending approval;
  a routine, an agent message or a timer never does. When Full access is on, approvals resolve at
  once for every agent and routine, except card fills, payments, credit holds and media choices.
  The owner can still stop each run.
- **Self-improvement never edits locked rules.** Approval, safety, credential, payment and
  permission-mode rules are locked, and so is each structured setting. A learning proposal cannot
  change or retire them. A lesson about which provider, model or effort works best is allowed.
- **Keep PolyForm Noncommercial 1.0.0.** Keep `LICENSE` in full, its two `Required Notice:` lines, and
  the `NOTICE` entries of each part that stays. Do not add incompatible dependencies.

## Owner product rules

- Chat reasoning effort is Medium by default for every agent, including inherited defaults. High is
  set only when the owner asks for it for that agent or task.
- Default models: Claude `claude-opus-5-5`, Codex `gpt-6.2-sol`, Gemini `gemini-4-neon`.
- Claude Code runs in `auto` permission mode. Never use a "don't ask" mode unless the owner says so
  or turned on Full access in Settings. When Full access is on, Claude Code uses `bypassPermissions`,
  Codex uses approval policy `never` and no sandbox, and Builder threads in Marion Code use
  `full-access`.
- Each agent has one role (`roleMode`): `builder` changes project code itself, `reporter` plans,
  delegates and reports but never edits a project repository, and `builder_reporter` does both. The
  prompt and the runtime guard of every provider must apply the same role. A role change applies to
  the next tool call, with no restart.
- Every local Builder run is a real Marion Code thread that the owner can open, steer and resume. The
  host never starts a provider CLI for a Builder.
- A provider that is off in Settings starts no chat turn and no Builder.
- Use the provider and model that the owner asked for. Never substitute one in silence. The only
  automatic change is the owner's quota fallback (Codex, then Gemini 4 Neon, then Claude Sonnet 5.5,
  all at Medium). It runs only on a confirmed quota exhaustion, never on a generic error, and the
  work card shows it.
- Change an agent's model or effort only at the next turn, never during a running turn.
- Never kill a run because it takes a long time. Never duplicate an active run.
- After sleep, a restart or a network loss, resume only approved work that is not running.
- UI: calm and uncluttered; Light, Soft and Dark themes; cobalt accents `#2f6fed` and `#6ea1ff`;
  teal for messages between agents; flat cards with a 10px radius and a 1px border; glow on all
  agent avatars; short one-word agent names; role labels of 2 words and 20 characters or fewer.
- Copy is brief and direct. Errors say what to do. Hide Retry when an error is not retryable.

## Product constraints

- Workspaces, conversations, attachments, browser data, memories and skills stay on the owner's Mac.
  The SQLite database is the source of truth.
- Outbound network use is limited to: the model providers, pages that agents visit, MCP servers that
  the owner adds (such as Marion Life at `https://marionberry.app/api/mcp` and Composio), Gmail and
  the official cost reports that the owner connects, and the update feed. Nothing else sends data off
  the Mac. `PRIVACY.md` lists each one.
- Agents keep their workspace, thread, and identity across provider switches and restarts.
  Do not reset an agent to simplify state.
- macOS-only behavior (TCC permissions, the screenshots folder, the microphone, native
  notifications, signing, Docker or Colima desktops) sits behind a typed adapter. The domain logic,
  IPC contracts and storage must build and test on Linux. Record each macOS-only check in
  [docs/mac-verification.md](docs/mac-verification.md).

## Effect

- Use Effect 4.0.0 for server and desktop domain services, schemas, typed errors, asynchronous
  workflows, and external I/O. Keep the Bun catalog and lockfile aligned.
- Read the installed Effect source and documentation. Do not use v3 compatibility aliases.
- Prefer named `Effect.fn`, `Effect.gen`, `Context.Service`, explicit layers, and `Schema.TaggedError`.
- Derive validated domain types from schemas. Decode untrusted values at their boundary. Do not
  validate trusted internal values again.
- Wrap expected I/O failures with `Effect.tryPromise` or `Effect.try` at the adapter. Keep causes
  private and safe.
- Run Effects at framework boundaries. Expose one Effect-returning operation per async service
  method. Do not add paired Promise methods.
- Reuse process-owned managed runtimes and await disposal in existing shutdown paths. Tie owned
  resources to finalizers. Do not add generic retry, fallback, or service-wrapper policies.
- The database host may import `effect` in addition to `node:*`. It remains a separate killable process
  and must not import Electron or the application database.

## Shared UI

`packages/ui` (`@marion/ui`) owns shared SolidJS controls and feature components. Reuse these
components before adding UI. Keep them independent of application contexts, desktop storage and
`window.marion`. Pass data and actions through typed props. Read
[packages/ui/AGENTS.md](packages/ui/AGENTS.md) before changing shared UI.

The app is designed for a computer screen. The narrowest window is the `minWidth` in
`src/main/main-window.ts`. It must also work at half the width of a laptop screen.

## Internal names

The workspace packages use the `@marion/*` scope, `window.marion` is the preload bridge, and the
database file is `marion.db`. Every name that the owner sees says Marion Agent.

The released migrations (`src/backend/migrations/0*.ts`) stay byte-identical to OpenBot 0.81.0. They
still import `OpenBotMigration` from `./migration` and `createOpenBotLogger` from `@openbot/logging`.
`migration.ts` exports `OpenBotMigration` as an alias of `MarionMigration`, and `@openbot/logging`
resolves to `packages/logging/src/released-migrations.ts` through the TypeScript `paths` and the
Vite and Vitest aliases. Keep these aliases while a released migration uses them.

The app keeps its data in its own folder (`Marion Agent Next`, bundle id `app.marion.agent.next`) so
that it never shares files with the old Marion Agent app (`Marion Agent/marion-agent.db`). It reads
the old app's data only through the bot export importer.

## Comments

Never add comments to code or configuration files. This includes line, block, doc (JSDoc and
TSDoc), JSX, HTML, CSS, SQL, YAML and shell comments. Do not keep a comment in a line that you
change. Show intent with names, types and small functions. Put the reason for a change in the
commit message or `docs/`.

Only these remain, because a tool reads them: license headers, shebangs, `/// <reference>`,
`@vitest-environment`, `@ts-expect-error`, `biome-ignore`, `#__PURE__`, `# shellcheck`,
`# syntax=`, JSDoc types in plain `.js` files, file headers that a generator writes, the
`// scope:` line of each GritQL rule, and the `// flag` markers of lint fixtures. Vendored code,
fixtures, released schemas and released migrations keep their comments.

## Interface text

Text that the owner reads comes from `@marion/i18n` catalog keys. English is the only language.
Do not write a literal in UI code. Errors that main or the backend send use `sourceText(key)`.

## Checks

In a cloud session, run the full set before each commit that changes code:

1. `bun install --frozen-lockfile` in a fresh worktree.
2. `bun run check:migrations`, `bun run check:ui`, `bun run lint`.
3. `bun run typecheck:node`, then `bun run typecheck:renderer`.
4. `bun run test:desktop` (or `bun run test:changed` for a small change).
5. `bun run build`.

On the owner's Mac, run only the narrowest test and lint the changed files. Do not run
`bun run format`: it rewrites the whole repository. Use
`biome check --write --max-diagnostics=none <paths>` for changed files. Do not bypass the
pre-commit hook with `--no-verify`.

## Tests

- Prefer E2E scripts under `scripts/` (`*-e2e.ts`, `*-smoke.ts`) that drive the real process with
  fake providers and write a report under `.marion-build/`.
- Vitest files are permitted for: database migrations (data-preservation fixtures for each affected
  released schema), the trust boundary, secret redaction, lint and UI check fixtures, and the
  owner's rule engines: approval supersede rules, effort and model resolution, quota fallback,
  agent message limits, the bot export importer, and the learning guardrails.
- Wait for state, an event, or a promise, not elapsed time. Assert behavior and data, not markup,
  classes or snapshots. Do not add `data-testid` hooks.

## Development processes

- `bun run dev` starts this worktree's app with its own profile. `bun run dev:stop` stops it.
- Never kill by process pattern, such as `pkill -f electron`. Target a PID that you started.
- Use `bun run dev:automation` for smoke checks. `snapshot` and `screenshot` are read-only;
  `click` and `type` need `--allow-mutations` and a named instance.

## Terms

- **agent** is the type name. The UI may say "bot". Released names stay: `bot`/`botId` in old
  migrations and `~/OpenBot/Bots` path prefixes in migration code.
- Use [docs/glossary.md](docs/glossary.md) when naming a new type, table, IPC channel or string.

## Task-specific instructions

Read the instruction file for each directory you change.

| File | Scope |
| --- | --- |
| [src/renderer/AGENTS.md](src/renderer/AGENTS.md) | SolidJS, stores, components, palette |
| [src/main/AGENTS.md](src/main/AGENTS.md) | Renderer-to-main boundary and main-process ownership |
| [src/main/ipc/AGENTS.md](src/main/ipc/AGENTS.md) | Handler binding and endpoint registration |
| [src/backend/AGENTS.md](src/backend/AGENTS.md) | SQLite migrations and database creation |
| [packages/contracts/AGENTS.md](packages/contracts/AGENTS.md) | IPC contracts and their mirrors |
| [src/preload/AGENTS.md](src/preload/AGENTS.md) | Preload bridge and payload decoding |
| [packages/ui/AGENTS.md](packages/ui/AGENTS.md) | Shared SolidJS controls and feature components |

Write release notes in a new `changelog.d/<branch>.md` file, not in `CHANGELOG.md`, for every change
the owner can see. `bun run ship:local` moves them into `CHANGELOG.md` and What's New and stops
when they are missing (docs/RELEASING.md#whats-new).

## Pull requests

- Open a PR only when the owner asks.
- A merge to `main` does not ship. The owner installs builds on the Mac with `bun run ship:local`;
  the GitHub Release workflow runs only by hand ([docs/RELEASING.md](docs/RELEASING.md)). Do not bump
  the version for a patch.
- Report the focused checks that ran and what stays unverified on the Mac.
- A PR that adds `biome-ignore`, `@ts-expect-error` or `@ts-ignore`, widens a boundary to `any` or
  `unknown`, or uses an assertion to bypass a checker needs a named reason.
