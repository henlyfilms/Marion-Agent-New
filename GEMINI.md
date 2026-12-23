# Gemini and Antigravity instructions

Read [AGENTS.md](AGENTS.md) and the `AGENTS.md` of each folder that you change. They hold all the
rules of this repository.

To check a UI or interaction change, use the real app in an isolated development copy, not only
static checks: [docs/dev-app-testing.md](docs/dev-app-testing.md).

- Test windows stay in the background. Use a foreground window only after the owner says that the
  Mac is free. An idle Mac is not permission.
- Use only the isolated development profile of this worktree. Never touch live user data.
- Never kill by process pattern, such as `pkill -f electron`. Stop your stack with `bun run dev:stop`.
