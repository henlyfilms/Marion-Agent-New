# Test in the development app

`bun run dev` starts an isolated copy of the app for this worktree, with its own profile and ports.
`bun run dev:automation` reads and drives it. Use this to check a UI or interaction change in a real
Electron window.

## Steps

1. See if this worktree already has a stack: `bun run dev:status`. Use it if it is live.
2. Start the app: `bun run dev`. It keeps running, so start it as a background task.
3. Get the instance ID: `bun run dev:automation instances`.
4. Read the UI. These commands change nothing:

   ```bash
   bun run dev:automation snapshot --instance=<id>
   bun run dev:automation screenshot --instance=<id> --out=.marion-build/dev-automation/<name>.png
   ```

5. Click and type. These commands need `--allow-mutations` and `--instance=<id>`:

   ```bash
   bun run dev:automation click --instance=<id> --role=<role> --name="<name>" --allow-mutations
   bun run dev:automation type --instance=<id> --role=<role> --name="<name>" --text="<text>" --allow-mutations
   ```

6. Stop the stack that you started: `bun run dev:stop`.

Add `--wait-for=<role>,<name>` to wait for a control. For a full test plan of a change, use the
[smoke skill](../.agents/skills/smoke/SKILL.md).

## Test windows stay in the background

On macOS, each unpackaged run (`bun run dev`, the Electron scripts, `test:browser`) keeps its windows
invisible. The windows still draw and take input from the automation tools. The run has no Dock icon,
takes no focus, and opens no dialog, notification or other app. `src/main/background-windows.ts` does
this.

- In each new Electron test, import `keepInBackground` and call it first. Do not use `bringToFront`.
- Use `bun run dev --foreground` or `MARION_DEV_WINDOW_FOCUS=foreground` only after the owner says
  that the Mac is free. An idle Mac is not permission.
- To prove a run, start `swift scripts/watch-frontmost-app.swift` at the same time. It logs the front
  app and writes `FAULT` when a test app takes focus, shows a window or gets a Dock icon.

## Safety

- Use only the isolated development profile of this worktree. Never point a test at live user data.
- Never drive or stop the app of another worktree.
- Never kill by process pattern, such as `pkill -f electron`. Stop only the stack or the PIDs that you
  started.
- Never widen permissions to make a test pass.
