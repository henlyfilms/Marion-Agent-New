# Sessions of other desktop apps

Marion Agent shows the sessions of Claude, ChatGPT (Codex) and Antigravity on this computer. The owner
reads them live from Sessions > Desktop apps, or from Desktop apps in Marion Code. A reply continues the
session as a chat in Marion Code.

## Parts

- `src/backend/external-sessions/external-sessions.ts`: the service. It joins the lists, reads one
  session, and opens a session in its own app. It only reads.
- `claude-external-sessions.ts`, `codex-external-sessions.ts`, `antigravity-external-sessions.ts`: one
  reader for each app. They hide archived sessions, helper sessions, and sessions that Marion Agent or
  Marion Code started.
- `claude-transcript.ts`, `codex-transcript.ts`, `antigravity-transcript.ts`: change the records of one
  app into messages. `transcript-builder.ts` joins steps, keeps the task list, and cuts long text.
- `open-session-files.ts`: finds the sessions that a running app holds open (`lsof`).
- `src/main/marion-code/desktop-session-continuer.ts`: continues a session in Marion Code.
- `packages/ui/src/features/sessions/ExternalSessions.tsx` and `ExternalTranscript.tsx`: the view in
  Marion Agent. `src/renderer/src/features/sessions/external-sessions-controller.ts` holds its state.
- `marion-code/apps/web/src/components/desktopSessions/`: the view in Marion Code. It asks Marion Agent
  through the frame messages `marion-code:external-sessions-request` and `-result`.

## Messages

A message is `user`, `assistant`, `steps`, `plan`, `question`, `report`, `recap` or `notice`
(`packages/contracts/src/ipc-external-sessions.ts`). `read` takes the version that the view has. When
nothing changed, `content` is `null` and the view keeps its messages.

The view reads the newest 100 messages. "Show earlier messages" doubles that number, to
`EXTERNAL_MESSAGE_LIMIT`. After that, the view tells the owner to open the session in its app.

## Where the data is

| App | List | Messages | Open now |
| --- | --- | --- | --- |
| Claude | `claude-code-sessions/**/local_*.json`, `~/.claude/projects` | the session `.jsonl` file | `claude agents --json` |
| ChatGPT (Codex) | `~/.codex/state_5.sqlite` | `thread_history_1.sqlite` | an open file in `thread-writer-locks` |
| Antigravity | `conversation_summaries.db` | `transcript.jsonl` of the conversation | the open conversation `.db` file |

Chats on claude.ai and chatgpt.com stay in the cloud. Marion Agent does not read them, and does not
use the cookies or tokens of another app.

## How a reply goes

A second program on an open session loses the reply or damages the session. Thus Marion Agent never
writes to a session of another app. It continues the session as a chat of its own:

1. `DesktopSessionContinuer` reads the session and selects a folder (`sessionPlace`). A folder that is
   gone gives the main repository, or the spare folder "Desktop sessions".
2. `POST /api/marion-agent/desktop-sessions` makes the thread in Marion Code with the messages, the
   model and the effort. The route is in `observedSessionsHttp.ts`. When the folder is there, the
   provider makes a fork of the session, and the model keeps its full memory.
3. The reply goes to that thread through the usual dispatch, and Marion Code opens the thread.

The thread id contains the version of the session. A second reply goes to the same thread. When the
session got new messages in its own app, the next reply makes a new thread. The message id of a reply
stays the same until it is sent, so a second try cannot send it two times.

`desktop-session-continuations-v1.json` in the data folder keeps the links. The list hides the forks.
The approval settings of Marion Code apply to the thread. When Marion Code does not start, the view
keeps the text and shows the error.

## Test

`bun scripts/external-sessions-e2e.ts` runs the service on made-up sessions with made-up programs.
`bun scripts/external-sessions-fixture.ts write <folder>` writes the same sessions for the dev app. Start
the dev app with `MARION_EXTERNAL_SESSIONS_HOME=<folder>`. Without it, the dev app reads an empty folder
and never the sessions of the owner.
