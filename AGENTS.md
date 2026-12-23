# Repository guidance

Marion Agent is a personal desktop app for one owner (Henly) on macOS. It runs a team of AI agents
("bots" in the UI) with their own workspaces, memories, skills, routines and approvals. It is not a
public product: there are no accounts, no billing, no telemetry, no native mobile app and no servers
of other people. Phone access serves the same UI to the owner's iPhone over their own Tailscale
network.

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
- Default models: Claude `claude-opus-5-6`, Codex `gpt-6.3-astra`, Gemini `gemini-4-neon`, all at
  Medium.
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
- The app is designed for a computer screen. It must also work at half the width of a laptop screen,
  down to the `minWidth` in `src/main/main-window.ts`.

## Product constraints

- Workspaces, conversations, attachments, browser data, memories and skills stay on the owner's own
  computers: the Mac, and each other computer of the owner that they add as a server over Tailscale or
  SSH. Marion Code sessions and whole bots can run there
  ([docs/architecture/bot-servers.md](docs/architecture/bot-servers.md)). Never send this data to any
  other place.
- The SQLite database is the source of truth. Agents keep their workspace, thread, and identity
  across provider switches and restarts. Do not reset an agent to simplify state.
- `PRIVACY.md` lists each outbound connection. Do not add one that the owner did not ask for, and add
  each new one to that list in the same change.
- macOS-only behavior (TCC permissions, the screenshots folder, the microphone, native
  notifications, signing, Docker or Colima desktops) sits behind a typed adapter. The domain logic,
  IPC contracts and storage must build and test on Linux. Record each macOS-only check in
  [docs/mac-verification.md](docs/mac-verification.md).

## Effect

- Use the catalog-pinned Effect 4 for server and desktop domain services, schemas, typed errors,
  asynchronous workflows, and external I/O. Read `node_modules/effect/AGENTS.md` and the installed
  source; do not use v3 names from memory.
- Prefer named `Effect.fn`, `Effect.gen`, `Context.Service`, explicit layers, and `Schema.TaggedError`.
- Derive validated domain types from schemas. Decode untrusted values at their boundary. Do not
  validate trusted internal values again.
- Wrap expected I/O failures with `Effect.tryPromise` or `Effect.try` at the adapter. Keep causes
  private and safe.
- Run Effects at framework boundaries. Expose one Effect-returning operation per async service
  method. Do not add paired Promise methods.
- Reuse process-owned managed runtimes and await disposal in existing shutdown paths. Tie owned
  resources to finalizers. Do not add generic retry, fallback, or service-wrapper policies.

## Internal names

The app started as a fork of OpenBot 0.81.0, so released migrations keep OpenBot names
([src/backend/AGENTS.md](src/backend/AGENTS.md#frozen-migrations)). The workspace packages use the
`@marion/*` scope, `window.marion` is the preload bridge, and the database file is `marion.db`. Every
name that the owner sees says Marion Agent.

The app keeps its data in its own folder (`Marion Agent Next`, bundle id `app.marion.agent.next`) so
that it never shares files with the old Marion Agent app (`Marion Agent/marion-agent.db`). It reads
the old app's data only through the bot export importer.

`marion-code/` is Marion Code, a fork of T3 Code: a separate pnpm workspace with a React web app and
an Effect server. The root lint, tests and typecheck do not read it. Check a change there with its own
`typecheck` and `test` scripts.

## Comments

Never add a comment of any kind (doc comments too) to a code or configuration file, and do not keep
one in a line that you change. Show intent with names, types and small functions. Put the reason for
a change in the commit message or `docs/`.

Only these remain, because a tool reads them: license headers, shebangs, `/// <reference>`,
`@vitest-environment`, `@ts-expect-error`, `biome-ignore`, `#__PURE__`, `# shellcheck`,
`# syntax=`, JSDoc types in plain `.js` files, file headers that a generator writes, the
`// scope:` line of each GritQL rule, and the `// flag` markers of lint fixtures. Vendored code,
fixtures, released schemas and released migrations keep their comments.

## Interface text

Text that the owner reads comes from `@marion/i18n` catalog keys, not from a literal. English is the
only language. Errors that main or the backend send use `sourceText(key)`.

## Checks

In a cloud session, run the full set before each commit that changes code:

1. `bun install --frozen-lockfile` in a fresh worktree.
2. `bun run check:migrations`, `bun run check:ui`, `bun run lint`.
3. `bun run typecheck:node`, then `bun run typecheck:renderer`.
4. `bun run test:desktop` (or `bun run test:changed` for a small change).
5. `bun run build`.

On the owner's Mac, run only the narrowest test (`bun run test:desktop -- <path>`) and lint the
changed files with `biome check --write --max-diagnostics=none <paths>`. Do not run `bun run format`:
it rewrites the whole repository. The pre-commit hook runs the UI check and the type checks. Do not
bypass it with `--no-verify`.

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
  [docs/dev-app-testing.md](docs/dev-app-testing.md) tells how to read and drive it.
- Test windows stay in the background, unless the owner says that the Mac is free. An idle Mac is not
  permission.
- Never kill by process pattern, such as `pkill -f electron`. Target a PID that you started.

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
| [src/main/ipc/AGENTS.md](src/main/ipc/AGENTS.md) | How to add an IPC endpoint, and what the phone can call |
| [src/backend/AGENTS.md](src/backend/AGENTS.md) | SQLite migrations, transactions and the database host |
| [packages/contracts/AGENTS.md](packages/contracts/AGENTS.md) | IPC contracts and shipped formats |
| [src/preload/AGENTS.md](src/preload/AGENTS.md) | Preload bridge and payload decoding |
| [packages/ui/AGENTS.md](packages/ui/AGENTS.md) | Shared SolidJS controls and feature components |
| [packages/team-client/AGENTS.md](packages/team-client/AGENTS.md) | Platform-free logic that main and the UI share |

Write release notes in a new `changelog.d/<branch>.md` file, not in `CHANGELOG.md`, for every change
the owner can see. `bun run ship:local` moves them into `CHANGELOG.md` and
[What's New](docs/RELEASING.md#whats-new), and stops when they are missing.

## Pull requests

- Open a PR only when the owner asks.
- A merge to `main` does not ship. The owner installs builds on the Mac with `bun run ship:local`;
  the GitHub Release workflow runs only by hand ([docs/RELEASING.md](docs/RELEASING.md)). Do not bump
  the version for a patch.
- Report the focused checks that ran and what stays unverified on the Mac.
- A PR that adds `biome-ignore`, `@ts-expect-error` or `@ts-ignore`, widens a boundary to `any` or
  `unknown`, or uses an assertion to bypass a checker needs a named reason.
