# Upgrade surfaces

The path inventory behind the gates in `SKILL.md`. Facts and locations only — the judgement about
what a change to one of these costs stays in `SKILL.md`.

## `userData` files

Every one of these is read and rewritten in place by whichever build opens it last. Nothing copies
any of them before an upgrade. A renamed constant means the old file is never read again; a bumped
`version` with no read path means the old file is read as garbage and replaced with defaults.

| File | Constant | Version handling |
| --- | --- | --- |
| `marion.db` | `DatabaseCore` in `src/backend/database/database-core.ts` | `schema_migrations`, gate A |
| `marion-setup-v2.json` | `SETUP_FILE`, `src/main/application-services.ts` | `src/main/setup-store.ts` accepts only `version === 2`, silent default otherwise |
| `marion-analytics-preference-v1.json` | `ANALYTICS_PREFERENCE_FILE`, `src/main/application-services.ts` | `src/main/analytics-preference-store.ts` |
| `marion-update-preference-v1.json` | `UPDATE_PREFERENCE_FILE`, `src/main/application-services.ts` | `src/main/update-preference-store.ts` |
| `marion-dynamic-island-preference-v1.json` | `DYNAMIC_ISLAND_PREFERENCE_FILE`, `src/main/application-services.ts` | `src/main/dynamic-island-preference-store.ts` reads `version` 1 and 2 forward into 3 |
| `marion-main-window-state-v1.json` | `MAIN_WINDOW_STATE_FILE`, `src/main/index.ts` | `src/main/main-window-state.ts` accepts only `version === 1` |
| `marion-code-ports-v1.json` | `MARION_CODE_PORTS_FILE`, `src/main/marion-code/marion-code-ports.ts` | accepts only `version === 1`; without it, the settings that Marion Code keeps in the browser start again |
| `marion-browser-state-v1.json` | `BROWSER_STATE_FILE`, `src/main/application-services.ts` | `readBrowserState` in `src/backend/browser-state.ts` reads `version` 1 and 2 forward into 2 |
| `marion-sidebar-layout-v1.json` | `SIDEBAR_LAYOUT_FILE`, `src/main/application-services.ts` | `src/backend/sidebar-layout-store.ts` |
| `marion-team-server-v1.json` | `TEAM_FILE`, `src/main/application-services.ts` | frozen as the last pre-accounts build left it |
| `marion-team-server-v2.json` | `TEAM_FILE_V2`, `src/main/application-services.ts` | `src/main/team-store.ts`; both files coexist so a downgrade still finds its host |
| `marion-remote-servers-v1.json` | `REMOTE_SERVERS_FILE`, `src/main/application-services.ts` | `src/main/remote-server-stored-shape.ts` reads v1/v2 as v3, preserves unreadable entries, refuses unknown versions |
| `remote/connection-<stack pid>.json` in the dev runtime directory | `developmentRemoteConnectionPath`, `src/main/development-runtime-directory.ts` | development only |
| `bots.json` | `LEGACY_AGENTS_STATE_FILE`, `src/backend/agent-store.ts` | permanent name; imported once under command id `legacy-import:bots:v1` |
| `mailbox.json` | `src/backend/mailbox-store.ts` | permanent name |
| `sunshine-credentials.json`, `sunshine-state.json`, `sunshine-apps.json`, `moonlight-config.json`, `moonlight-data.json` | `src/main/sunshine-moonlight-runtime.ts` | written by the vendored runtimes, not by Marion Agent |
| `avatars/agents/`, `agent-duplications/` | `src/backend/agent-store.ts` | directories under `userData` |
| `legacy-backup-v1/` | `DatabaseCore.backupLegacyFile` | one copy per named legacy file, `COPYFILE_EXCL`; **not** a general backup |

`marion-data.json` in `src/main/maintenance-service.ts` is the user-initiated export manifest, not
persisted state.

One versioned file lives outside `userData`: `.marion/skills-lock.json` under each agent workspace,
written by `src/main/skill-marketplace-service.ts`, which accepts only `version === 1`. It records
the marketplace skills installed into that workspace and is unrelated to the repository's own
`.agents/skills/`.

Derive this set rather than reading it off the table — see the `git grep` in gate B. The table is a
snapshot, and a serialization owner added after it was written will not be in it.

## Renderer `localStorage`

Kept in the Electron partition under `userData`, so it outlives the build that wrote it. Keyed by
string, not guarded by a `version` field, which is why the `git grep` in gate B does not reach it —
use the key-inventory diff there instead. Derive the set rather than reading it off this table.

| Key | Owner |
| --- | --- |
| `marion:sidebar-pins:v1` | `src/renderer/src/features/sidebar/sidebar-pins.ts` |
| `marion:sidebar-collapsed:v1` | `src/renderer/src/features/sidebar/sidebar-sections.ts` |
| `marion:sidebar-people-order:v1` | `src/renderer/src/features/sidebar/sidebar-people-order.ts` |
| `marion:left-panel-collapsed`, `marion:left-panel-width` | `src/renderer/src/layout.tsx`, `layout-constants.ts` |
| `marion:side-panel-width`; it falls back to the older `marion:settings-panel-width`. The older `marion:browser-panel-width` and `marion:browser-preview-panel-width` are not read | `src/renderer/src/components/side-panel-width.ts` |
| `marion:browser-pip-native-bounds` | `src/renderer/src/features/conversation/conversation-controller.ts` |
| `marion:completion-sound-enabled`, `marion:task-sound` | `src/renderer/src/completion-sound.ts`. The app writes both keys; `"false"` in the old key reads as Off, so an older version keeps the choice |
| `marion:analytics-app-version` | `src/renderer/src/App.tsx` |
| `marion:landing-preview-ready`, `marion:landing-preview-start` | `packages/contracts/src/landing-preview-messages.ts` |

The three `:v1` suffixes are the renderer's own version handling: bumping one to `:v2` abandons the
old entry rather than migrating it, so it resets that state for every installed user.

`sidebar-pins.ts` also carries `reownSidebarPinnedItems`, which rewrites a stored `bot-<uuid>` pin to
the matching `agent-<uuid>`. It is the reason gate B reads owners and not only keys: that migration
changed the value under an unchanged key, so a key-only diff reports it as clean.

## `~/Marion`

Built in the `AgentStore` constructor, `src/backend/agent-store.ts`:

| Directory | Note |
| --- | --- |
| `~/Marion/Agents/<agent-id>` | the current workspace root |
| `~/Marion/Bots/<bot-id>` | the pre-rename root; permanent, still live after a v13-less restore |
| `~/Marion/Shared` | |
| `~/Marion/Downloads` | |

`src/backend/workspace-paths.ts` resolves four permanent prefixes — `~/Marion/Agents/<id>/`,
`Marion/Agents/<id>/`, `~/Marion/Bots/<legacy-id>/`, `Marion/Bots/<legacy-id>/` — and
`rebaseLegacyWorkspacePath` rebases in both directions, because migration v13's directory move gives
up on `EXDEV` or a permission error while the message paths have already been rewritten.

## Migration constants

All in `src/backend/marion-database-schema.ts`:

| Constant | Value or meaning |
| --- | --- |
| `BASELINE_SCHEMA_VERSION` | `8` — the frozen baseline (`migrations/0008-baseline.ts`), where a new database starts |
| `MIGRATIONS` | one contiguous entry per version from 8 up; read the last one from the release tag, never from here — a number written down here is stale the next time a migration ships |
| `LATEST_SCHEMA_VERSION` | derived from the last `MIGRATIONS` entry |
| `validateMigrationRegistry` | throws on a non-contiguous version |

Tests: `src/backend/marion-database-schema-parity.test.ts` (a new database from an empty file must match the recorded history),
`src/backend/marion-database.test.ts` (including "rejects a database created by a newer
application").

## IPC channel list and its mirrors

`packages/contracts/src/ipc-endpoints.ts` declares every channel. Per the table in
`packages/contracts/AGENTS.md`:

| Mirror | What it is |
| --- | --- |
| `src/main/index.ts` and `src/main/ipc/` | the `handleTrusted` registrations, one file per domain |
| `src/preload/index.ts` | the `invoke` calls the renderer reaches |
| `src/renderer/src/preview/mock-marion.ts` | the second implementation Storybook and the preview run against |

`src/main/ipc-channel-coverage.test.ts` links main and preload statically. The mock is covered by
`tsc` in both directions because it is annotated `: MarionDesktopApi`.

## Updater and packaging

| Path | Fields that matter |
| --- | --- |
| `electron-builder.yml` | `appId` (`app.marion.agent.next`), `artifactName`, `electronUpdaterCompatibility`, `publish` owner/repo, `mac.extendInfo.ElectronTeamID` (`ZTRDTUL87R`), `extraResources` |
| `src/main/update-service.ts` | the four `UpdateAdapter` behaviours, documented on the type |
| `scripts/verify-update-artifacts.ts` | 700 MiB update artifact, 750 MiB DMG, manifest, blockmap, no voice model |
