# Gemini / Antigravity Builder Instructions

Follow [AGENTS.md](AGENTS.md) for all architecture, coding, testing, and PR rules in this repository, including the directory-specific `AGENTS.md` files for any folder you touch.

## Real Isolated Desktop App Testing

You have access to the same isolated macOS dev-app automation workflow as Codex. Use it to verify UI and interaction changes in a real Electron window rather than relying only on static code checks:

1. Start an isolated dev instance for this worktree (uses its own profile and ports; never touches live user data):
   ```bash
   bun run dev
   ```
2. Discover the running instance ID:
   ```bash
   bun run dev:automation instances
   ```
3. Inspect the live UI (read-only):
   ```bash
   bun run dev:automation snapshot --instance=<id>
   bun run dev:automation screenshot --instance=<id> --out=.marion-build/dev-automation/<name>.png
   ```
4. Drive real clicks and typing against the named dev instance (requires `--allow-mutations` and `--instance=<id>`):
   ```bash
   bun run dev:automation click --instance=<id> --role=<role> --name="<name>" --allow-mutations
   bun run dev:automation type --instance=<id> --role=<role> --name="<name>" --text="<text>" --allow-mutations
   ```
5. Always stop the dev stack you started when done:
   ```bash
   bun run dev:stop
   ```

Safety rules:
- Keep all testing inside this worktree's isolated dev profile; never point at or mutate live user data.
- Never widen permissions or kill unrelated Electron processes (`pkill -f electron` is forbidden; target only the stack/PIDs you started).
