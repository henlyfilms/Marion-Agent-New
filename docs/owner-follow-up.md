# Owner follow-up batch

This list holds the work that the autonomous batch of 2026-12-05 left for the owner. Each item needs the owner's Mac, accounts, devices or a product decision. Do these together as one later batch.

## Checks on the real Mac app

- Screenshot picker: Cmd+Shift+S opens and closes the picker. The Linux tests used Ctrl+Shift+S.
- Charts: Usage and Stats with real usage data in a packaged build, and the Soft theme.
- Dictation: real microphone, click during a silence pause, switch chats A and B while recording, native IME undo.
- Dictation finish time: run `bun scripts/voice-host-bench.ts` with Parakeet Unified EN 0.6B before and after "Reuse decoded parts", cold and warm, short and long clips.
- Undo and redo: one Cmd+Z never undoes twice (page handler and Edit menu). Edit menu clicks. Ctrl+Y and Ctrl+Shift+Z on a real Windows machine.
- Private chat: Soft theme, the show-setting card opens the Private chat row, the lock badge in a collapsed sidebar.
- Work Cards: "Loading up the model…" during a real cold Ollama load. Cards in the real app, not only in Storybook. Avatar click on a Reporter card now opens the Trace.
- Memory guard: macOS memory pressure against Activity Monitor, a real Ollama with a loaded model, a low RAM limit that pauses and resumes new work, real multi-agent bursts.
- Ollama direct route: the Qwen3 abliterated model that showed "no user query found in messages", tool calls (remember, ask_coder) on a model with tools, the exact error text of a model without tools, Stop during a tool call, an image turn, migration of a real saved OpenCode + Ollama profile, the Endpoints "Add" button with OpenCode not installed.
- Builder location: the Local/Cloud selector, the Work Card badge and the Reporter build guard with a real Claude cloud session.
- Claude CLI: the Finder-launched app finds `claude` on its PATH. Real claude.ai sign-in, policy and scope error texts match the failure classes. Real orphaned subagents stop with the run.
- Window shell: macOS title bar divider and window-button clearance in a window and in native fullscreen, at 67%, 100% and 150% interface size, Simple and Advanced.
- Not reproduced in Storybook, try on the Mac: the Advanced header control left of "+" that vanishes on hover (F7.1), and the Send arrow left of centre (F7.4).
- What's New shows real notes after the next auto-bumped release.
- Release tracking: Settings > Updates during a real Release run, one ready notice per version, a canceled run shows as replaced and never as failed.
- Owner images: a Retina screenshot sent to a real Claude account; pasted images in drafts survive a real reload and restart; the "Show progress notes in chat" switch in a real profile.
- Gemini: real account data on the usage rail and per-run deltas.
- Learn every turn: the toggle in the live Settings > Learning tab.
- `scripts/linux-computer-e2e.ts` on a machine where Docker runs.

## Real provider CLIs and accounts

- Codex CLI accepts `-c developer_instructions=...`, and its JSON events `collab_tool_call`, `agents_states` and `command_execution` match what the subagent guard reads.
- Gemini CLI headless mode waits for its subagents before the final JSON result.
- Batch 2.9 (B13): the ChatGPT "MCP unavailable" message needs the owner's ChatGPT account.
- Batch 2.10 (B14): the iPhone web app, Tailscale Serve HTTPS and the Mobile Safari audit need the owner's Mac, tailnet and iPhone.

## Product decisions

- Compaction: cache-expiry compactions count toward the one automatic compaction per chat. Keep this?
- Dictation undo: a manual edit clears undo as well as redo, and undo does nothing after the draft changes. Keep this?
- Custom dictation model import does not exist yet. Choose the model format and how the host loads it.
- Ollama: a control to hide one discovered model; pass the owner's external MCP servers to the direct route (today it sends only Marion tools); official Ollama, Qwen, Llama, Gemma and Phi vectors in place of the simplified marks.
- Private chat: an owner-made channel with a private agent in it becomes invisible to other agents. Keep this?
- Reporter card: a click on the avatar opens the Trace, and the title, chevron and keyboard expand the steps. Keep this?
- GitHub approvals: an ordinary `git push` to a named remote and an unprotected branch no longer asks. Protected branches, force, delete, tags and URL pushes still ask.

## Release closure (F12)

- Signed macOS package build and packaged E2E on the exact release commit, install on the host when it is idle, post-install smoke test.

## Test environment note

- `src/backend/agent-data/agent-database-version.test.ts` fails only on Node 22, which lacks `DatabaseSync.setAuthorizer`. The repo needs Node 24 (`engines`), and Electron ships Node 24. It passes there.
