# Run Marion Agent from a folder on the Mac

All the code is in this one repository. Keep one copy of it in one folder on the Mac, and run and
change it from there.

## The folder

```text
~/Desktop/CLAUDE CODE/projects/Marion Agent/      the repository (all code, docs and scripts)
~/Library/Application Support/Marion Agent Next/  the app's data (SQLite database, agents, memories)
~/Marion/Agents/                                  the agents' workspaces
```

The repository folder holds only code. The app keeps your data in its own folders above, so a new
copy of the code never deletes your agents, chats or memories. Do not move the data folders.

## One-time setup

1. Install the Xcode command line tools:

   ```bash
   xcode-select --install
   ```

2. Install Bun 1.4.2 (the exact version) and Node.js 24:

   ```bash
   curl -fsSL https://bun.sh/install | bash -s "bun-v1.4.2"
   ```

   ```bash
   brew install node@24 gh
   ```

3. Sign in to GitHub once, so that you and your agents can push and open pull requests:

   ```bash
   gh auth login
   ```

4. Get the code into the folder:

   ```bash
   mkdir -p ~/Desktop/"CLAUDE CODE"/projects && cd ~/Desktop/"CLAUDE CODE"/projects && gh repo clone henlyfilms/Marion-Agent-New "Marion Agent"
   ```

5. Install the packages:

   ```bash
   cd ~/Desktop/"CLAUDE CODE"/projects/"Marion Agent" && bun install --frozen-lockfile
   ```

## Run it

```bash
cd ~/Desktop/"CLAUDE CODE"/projects/"Marion Agent" && bun run dev
```

`bun run dev` opens a development copy of the app with its own profile, next to the installed app.
`bun run dev:stop` stops it.

To build an app that you can drag to Applications:

```bash
bun run dist:mac
```

The installed app also updates itself from GitHub Releases after each merge to `main`.

## Get the newest code

```bash
cd ~/Desktop/"CLAUDE CODE"/projects/"Marion Agent" && git checkout main && git pull && bun install --frozen-lockfile
```

## Work with Claude Code in this folder

Open Claude Code in the folder. It reads `AGENTS.md` for the rules. Ask it to make a branch for
each change and to open a pull request. Each merge to `main` ships a new version of the app.

## What is where on GitHub

- `main`: all the merged work. This is the only branch you need.
- `claude/practical-lamport-xaubx5`: an old iPhone web app test from before the rebuild. It is not
  merged, because it brings back code that the rebuild removed. It stays on GitHub for reference.
- `archive/*` and `build/*`: old OpenBot branches. You do not need them.
