# Sessions of other desktop apps

Marion Agent shows the sessions of Claude, ChatGPT (Codex) and Antigravity on this computer. The owner
reads them live and replies to them from Sessions > Desktop apps, or from Desktop apps in Marion Code.

## Parts

- `src/backend/external-sessions/external-sessions.ts`: the service. It joins the lists, selects how to
  reply, runs the replies of one session in order, and keeps the last error of each session.
- `claude-external-sessions.ts`, `codex-external-sessions.ts`, `antigravity-external-sessions.ts`: one
  reader for each app. They only read. They hide archived sessions, helper sessions, and sessions that
  Marion Agent or Marion Code started.
- `open-session-files.ts`: finds the sessions that a running app holds open (`lsof`).
- `session-replies.ts` and `session-processes.ts`: start the program of the app and give it the reply.
- `resources/claude-replies`: the Claude plugin that takes replies for an open session.
- `packages/ui/src/features/sessions/ExternalSessions.tsx`: the view in Marion Agent.
- `marion-code/apps/web/src/components/desktopSessions/`: the view in Marion Code. It asks Marion Agent
  through the frame messages `marion-code:external-sessions-request` and `-result`.

## Where the data is

| App | List | Messages | Open now |
| --- | --- | --- | --- |
| Claude | `claude-code-sessions/**/local_*.json`, `~/.claude/projects` | the session `.jsonl` file | `claude agents --json` |
| ChatGPT (Codex) | `~/.codex/state_5.sqlite` | `thread_history_1.sqlite` | an open file in `thread-writer-locks` |
| Antigravity | `conversation_summaries.db` | `transcript.jsonl` of the conversation | the open conversation `.db` file |

Chats on claude.ai and chatgpt.com stay in the cloud. Marion Agent does not read them, and does not
use the cookies or tokens of another app.

## How a reply goes

A second program on an open session loses the reply or damages the session. Thus:

| `reply` | When | What Marion Agent does |
| --- | --- | --- |
| `send` | the session is closed | continues it with the program of the app |
| `queue` | Codex has it open, or Claude has it open with the plugin | gives the reply to the open app |
| `connect` | Claude has it open, the plugin is off | asks the owner to turn on replies, or makes a copy |
| `restart` | the plugin is on, but the session started before it | asks the owner to open the session again |
| `app` | Antigravity has it open | opens Antigravity |

When Marion Agent cannot check if a session is open, it refuses the reply.

A reply never skips an approval. Codex approvals are declined, Antigravity permission requests are
cancelled, and `bypassPermissions` is not given to Claude.

The Claude plugin is off until the owner turns it on. Marion Agent then copies it to
`~/.claude/skills/marion-agent-replies`. "Turn off replies" removes the plugin and its inbox.

## Test

`bun scripts/external-sessions-e2e.ts` runs the service on made-up sessions with made-up programs.
`bun scripts/external-sessions-fixture.ts write <folder>` writes the same sessions for the dev app. Start
the dev app with `MARION_EXTERNAL_SESSIONS_HOME=<folder>`. Without it, the dev app reads an empty folder
and never the sessions of the owner.
