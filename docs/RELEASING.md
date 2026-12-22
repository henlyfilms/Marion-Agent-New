# Releasing Marion Agent

Marion Agent ships as a GitHub Release of `henlyfilms/Marion-Agent-New`. Installed apps read the
update feed (`latest-mac.yml`) of that repository through `electron-updater` (`publish` in
`electron-builder.yml`). The owner updates in the app: Settings › Updates (or the app menu) ›
Check for updates, then Download, then Restart to update. There is no Windows or Linux build and no
store.

## Ship a version

For now, build on the Mac. GitHub does not build a release when a change reaches `main`.

```bash
bun run ship:local
```

The command builds the Apple silicon app (`electron-builder --dir`) and copies it to a temporary name
in `/Applications`. Then it quits Marion Agent, moves the old `/Applications/Marion Agent.app` to the
Trash, gives the new app its name, and opens it. If the copy fails, the old app stays in place and
keeps running. If a rename fails, the old app moves back and opens again. If `osascript` cannot tell
whether the app runs, the command stops and changes nothing. The version is one patch more than the installed app, or the
`package.json` version if that is higher. Use `bun run ship:local --install-only` to install the last
build again without a new build.

A local build does not publish an update feed, so the in-app Check for updates finds nothing new.
When other people use the app, build on GitHub again: open the Release workflow in the Actions tab
and select Run workflow on `main`. It picks the version: the `package.json` version if no release
has it yet, else one patch more than the newest release. A publish that has started always
finishes, so no half-made draft release stays. Run `bun run release:minor` or `release:major` only
to start a new minor or major line.

The build uses the `macos-latest` runner. In December 2026 the `macos-15` arm64 pool often had no
free runner: jobs waited 5 minutes or more, and GitHub dropped some after 15 minutes ("The job was
not acquired by Runner"), while `macos-latest` started in seconds. When GitHub drops the build with
that message, the `retry` job starts the workflow again on the same commit, up to 3 attempts. It
does not start again when the build stopped for a different reason (for example, you cancelled the
run), when a newer commit is on `main`, or when another release run for the commit is active.

A manual run of the workflow also runs a real in-app update install (`scripts/mac-update-install-e2e.ts`): a copy of the app
checks a local feed, downloads a newer ZIP, restarts, and must be replaced by it. It publishes
nothing.

If a release is bad, merge a fix. Do not replace the files of a published version.

## Signature

The macOS updater (Squirrel.Mac) installs an update only when the new app satisfies the designated
requirement of the running app. A plain ad-hoc signature requires the exact build (`cdhash`), so no
later build could satisfy it. `build/mac-update-signature.mjs` (the `afterSign` hook) signs the app
with the requirement `identifier "app.marion.agent.next"`. Every build has the same
requirement, so each one can update the one before. No certificate or secret is necessary.

The hook makes a new self-signed code signing certificate (`Marion Agent Local Signing`) in a
temporary keychain for each build, signs with it, and deletes the keychain. The certificate is not
kept: the requirement names only the identifier, so any build satisfies it. macOS treats an ad-hoc
app by its exact build for privacy access (Microphone, Screen Recording, Accessibility, Automation),
so each ad-hoc update asked again. A signature with a certificate lets macOS use the requirement.
In CI a failure to sign with the certificate stops the build; a local build falls back to ad hoc.

## Keychain

The Keychain ties "Always Allow" to the exact build of an app that has no Apple team ID, so a new
build asks again. Marion Agent does not use the Keychain on macOS: secrets use
`secret-storage.key` in the app data folder, and the cookie encryption fuse is off. At the first
start after this change, `src/main/keychain-release.ts` reads the old "Marion Agent Safe Storage"
password one time with `/usr/bin/security`, keeps only the derived key in
`legacy-safe-storage.key` (mode 600) to read old secrets, and moves the browser cookies to plain
values. If the owner declines, it asks again at the next start.

The update feed and the files come from the GitHub Releases of this repository over HTTPS, and
`electron-updater` checks the SHA-512 of the ZIP against `latest-mac.yml`. Only a person who can
publish a release of this repository can ship an update.

## First install

An app built before this change requires its exact build, so it cannot take an update. Install a
release from its DMG one time:

1. Open the [latest release](https://github.com/henlyfilms/Marion-Agent-New/releases/latest) and
   download `Marion-Agent-X.Y.Z-arm64.dmg`.
2. Quit Marion Agent, open the DMG and drag Marion Agent to Applications. Replace the old copy.
   The data stays in `~/Library/Application Support/Marion Agent Next`.
3. macOS cannot check an ad-hoc app from the internet, so it blocks the first start. Open System
   Settings › Privacy & Security and select Open Anyway for Marion Agent.

Later versions install from the Update button.

## Build on the Mac

`bun run dist:mac` builds the same DMG and update ZIP as the workflow, with the same signature, so
a local build can also take later updates. `bun run verify:package` checks an unpacked build
(`bun run package`).

## Provider CLI pins

Installed apps offer the latest upstream release of each provider CLI (see
[Provider CLI updates](architecture/providers.md#provider-cli-updates)). The pinned version in
`native-runtime.lock.json` is the first-install fallback. To stop a broken upstream release, add its
version to the provider's list in `BUNDLED_BLOCKED_VERSIONS` in `src/main/provider-runtime-releases.ts`
and ship a release.

### Pin the Gemini CLI

`native-runtime.lock.json` pins Google's Antigravity CLI for the Gemini provider by hand. Read the
tag of `https://api.github.com/repos/google-antigravity/antigravity-cli/releases/latest` and set
`version` to it (the tags have no `v`). For each target, download `agy_cli_<target>.tar.gz` from that release, and check its SHA-256 against the asset
`digest`. Set `url`, `assetSha256`, `downloadBytes`, `installedBytes` (the size of the extracted
`antigravity`) and the SHA-256 of `bin/antigravity`. Do not commit an archive: Google's license does not allow redistribution.

### Pin the Cline CLI

`native-runtime.lock.json` pins the Cline CLI by hand. Read the npm `latest` version of
`@cline/cli-darwin-arm64` and set `version`. For each target, download the platform package
`@cline/cli-<os>-<arch>` (`windows-x64` for Windows) from `registry.npmjs.org`, and set the tarball
SHA-256 and size, the SHA-256 of `bin/cline` (`bin/cline.exe` on Windows) and of
`extensions/plugin-sandbox-bootstrap.js`, and `installedBytes` above the extracted size. The npm
packages have no license file, so set `licenseSha256` to the SHA-256 of `LICENSE` at the
`cli-v<version>` tag of `github.com/cline/cline`.

### Pin the Kimi CLI

`native-runtime.lock.json` pins the Kimi Code CLI by hand. Read the `releases/latest` tag of
`github.com/MoonshotAI/kimi-cli` and set `version` and `tag` (the tag has no `v`). For each target,
download `kimi-<version>-<triple>-onedir.tar.gz` (`.zip` on Windows) from that release, and set the
asset SHA-256 and size, `installedBytes` above the extracted size, and the SHA-256 of each file in
`files`: `kimi` (`kimi.exe` on Windows), `_internal/base_library.zip` and the Python library. The
paths in `files` are relative to the archive's `kimi/` folder. Do not follow or copy the symbolic
links in the archive. Set `licenseSha256` to the SHA-256 of `LICENSE` at the version tag.

### Pin the Devin CLI

`native-runtime.lock.json` pins the Devin CLI by hand. Read `version` from
`https://static.devin.ai/cli/current/manifest.json` and set `version`. For each target, download
`devin-<version>-<triple>.tar.gz` (`.zip` on Windows) from `https://static.devin.ai/cli/<version>/`,
and check its SHA-256 against the manifest `sha256`. Set `url`, `assetSha256`, `downloadBytes`,
`installedBytes` (the size of the extracted `bin/` and `share/` folders), and the SHA-256 of
`bin/devin` (`bin/devin.exe` on Windows). `share/` holds only documentation, so it is not in
`files`.

### Pin the GitHub Copilot CLI

`native-runtime.lock.json` pins the GitHub Copilot CLI by hand. Read the tag of
`https://api.github.com/repos/github/copilot-cli/releases/latest` and set `version` without its
`v`. For each target, download `copilot-<target>.tar.gz` (`copilot-win32-x64.zip` on Windows) from
that release, and check its SHA-256 against the asset `digest`. Set `url`, `assetSha256`,
`downloadBytes`, `installedBytes` (the size of the extracted `copilot` or `copilot.exe`) and the
SHA-256 of `bin/copilot` (`bin/copilot.exe` on Windows).

## Pin Mistral Vibe

`native-runtime.lock.json` pins Mistral Vibe's ACP server by hand. Read the tag of
`https://api.github.com/repos/mistralai/mistral-vibe/releases/latest` and set `version` without its
`v`, and `licenseUrl` to `LICENSE` at that tag. For each target, download
`vibe-acp-<triple>-<version>.tar.gz` (`.zip` on Windows) from that release, and check its SHA-256
against the asset `digest`. Set `url`, `assetSha256`, `downloadBytes`, `installedBytes` above the
extracted size, and the SHA-256 of each file in `files`: `bin/vibe-acp` (`bin/vibe-acp.exe` on
Windows), `bin/_internal/base_library.zip`, the Python library, and
`bin/_internal/mistral_vibe-<version>.dist-info/licenses/LICENSE`. Do not follow or copy the symbolic
links in the archive.

### Pin the OpenCode CLI

`native-runtime.lock.json` also pins the OpenCode CLI that Marion Agent downloads for the OpenCode
provider before its first update check answers, by `@opencode/cli-*` npm platform package (OpenCode 2), asset SHA-256,
extracted binary SHA-256, byte counts, and the MIT license file. The OpenCode 2 tarballs carry no license, so the lock
names an `opencode-ai` (OpenCode 1) release in `licensePackage` and the app installs the same MIT file from it. Codex,
Claude, and Grok are pinned in the same file by hand; OpenCode has a script, because the version, all five platform
packages, and the license have to agree:

```bash
bun run pin:opencode-runtime                # the newest published release
bun run pin:opencode-runtime 2.1.1          # one exact version
bun run pin:opencode-runtime 2.1.1 1.19.3   # and one exact `opencode-ai` release for the license
```

The script downloads all five platform tarballs, checks that `package/package.json` names the package
and version the lock claims, hashes the extracted binary and the license, and runs the extracted
binary of the target that matches the host with `--version` and refuses a value that is not the pinned one. That last check is
what protects `verifyInstalledRuntime`, which compares the installed version for exact equality. The
script prints the block for review instead of rewriting the lock, so paste it over the `opencode`
entry and re-run it with that exact version: the command reports `already pins OpenCode <version>`
when the committed block matches byte for byte.

Run it on a version bump only.

### Pin the Computer Use driver

`native-runtime.lock.json` pins `cua-driver`, the third-party binary that gives every provider
Computer Use, by release tag, asset SHA-256, and one SHA-256 for each file Marion Agent ships. Unlike the
provider CLIs, the driver is packaged rather than downloaded on demand, so the release carries it and
the user installs nothing.

```bash
bun run pin:cua-driver 0.34.0
```

The script downloads all four `-binary` release assets, hashes each shipped file, and refuses a
release that renamed an asset or dropped a file. It prints the block for review instead of rewriting
the lock, so paste it over the `cuaDriver` entry. Use the versioned `cua-driver-rs-v*` tags; the
`nightly-cua-driver-rs-v*` tags are rebuilt daily and are not a pin.

`bun run prepare:cua-driver` then writes `build/cua-driver/<platform>/<arch>` from the pin, verifying
every digest before and after it installs, and `electron-builder.yml` copies that directory to
`resources/cua-driver/<platform>/<arch>`. Every `package`, `package:*` and `dist:*`
run does this first. The installer carries only its own target's driver, and `verify-macos-package.ts`
checks that the driver is present and that no other platform's is.

On macOS the driver arrives signed by Cua AI with the hardened runtime, a secure timestamp, and the
Automation entitlement. `mac.signIgnore` keeps that signature: re-signing it under Marion Agent's
inherited entitlements would drop the entitlement and break the driver's Automation route.
Notarization accepts a nested binary signed by another Developer ID team, and
`verify-macos-package.ts` fails if the Cua AI authority or the hardened runtime flag is ever lost.

### Pin the Bun tool runtime

`native-runtime.lock.json` also pins Bun, which is not a provider CLI: it is the runtime a STDIO MCP
server is started with on a computer that has no Node, and the staged layout puts a second name
`bunx` beside it so that `npx -y <package>` has something to answer it. The pin has its own script
for the same reason OpenCode does - the version, five platform packages, and the MIT license have
to agree:

```bash
bun run pin:bun-runtime         # the newest published release
bun run pin:bun-runtime 1.4.2   # one exact version
```

It works like the OpenCode script: it downloads all five platform tarballs, checks
`package/package.json` against the registry metadata, hashes the extracted binary and
`LICENSE.md`, runs `--version` on the target that matches the host, and prints the block for review
instead of rewriting the lock. Paste it over the `bun` entry and re-run it with that exact version
to get `already pins Bun <version>`.

The x64 entries are the `baseline` builds. Bun's plain x64 build needs AVX2 and answers a spawn on
an older machine with an illegal instruction and no message, which would reach the user as an MCP
server that never starts.

Move this pin at release preparation, with the release-upgrade-safety audit, and not on a schedule:
a pinned runtime is Marion Agent's supply chain, and a Bun security release only reaches users through an
Marion Agent release. One reviewed commit per release.

## Release notes

Each change writes its notes in its own file, `changelog.d/<branch>.md` with `-` for `/`. The version
bump moves the items of every file into `CHANGELOG.md` and deletes the files. Items that are still
under `## [Unreleased]` in `CHANGELOG.md` go first.

- Put each change that the owner can see in one of these groups:
  `### Added`, `### Changed`, `### Deprecated`, `### Removed`, `### Fixed`, `### Security`.
- Write one `- ` item for each change. Say what changed. For a fix, say what happened before.
- Write a step that the owner must do after the upgrade as a bold sentence that ends with a full
  stop, for example `**Sign in again after you upgrade.**`.

`scripts/check-release-notes.ts` stops a release when the section is missing, empty or appears two
times, or when it has an unknown group, an empty group, an item outside a group, or a placeholder
such as `TODO`. `bun run release:patch` (and `minor`, `major`) and the pre-commit hook run it.

### What's New

The What's New dialog uses edited excerpts of `CHANGELOG.md` in
`src/renderer/src/features/updates/whats-new-releases.json`. Before a release, add its version, date
and selected notes there. Put required upgrade steps in `notices`, and the rest in `added`, `changed`
and `fixed`. The app bundles this text; it reads no network for it.

`bun run ship:local` keeps both files current. Before it builds, it moves the `changelog.d` notes
into a `CHANGELOG.md` section for the new version and adds that section to What's New with
`scripts/sync-whats-new.ts`. It stops when there are no notes for the version, and when
`CHANGELOG.md` already has the version but `changelog.d` still has notes. A What's New entry
that is already there for the version stays; edit it by hand to keep only the notes that matter.
After the install, commit `package.json`, `CHANGELOG.md`, `changelog.d` and the What's New file.
