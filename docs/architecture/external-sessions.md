# Sessions of other desktop apps

Marion Agent shows the sessions of Claude, ChatGPT (Codex) and Antigravity on this computer. The owner
reads them live from Sessions > Desktop apps, or from Desktop apps in Marion Code. A reply goes to the same
chat.

## Parts

- `src/backend/external-sessions/external-sessions.ts`: the service. It joins the lists, reads one
  session, and opens a session in its own app. It only reads.
- `claude-external-sessions.ts`, `codex-external-sessions.ts`, `antigravity-external-sessions.ts`: one
  reader for each app. They list each session with no limit, mark archived sessions, and give a helper
  session the id of its parent (`parentId`). They hide sessions that Marion Agent or Marion Code started.
- `claude-transcript.ts`, `codex-transcript.ts`, `antigravity-transcript.ts`: change the records of one
  app into messages. `transcript-builder.ts` joins steps, keeps the task list, and cuts long text.
- `open-session-files.ts`: finds the sessions that a running app holds open (`lsof`).
- `src/main/marion-code/desktop-session-continuer.ts`: continues a session in Marion Code.
- `src/main/marion-code/desktop-session-overrides.ts`: keeps the names, archive marks and deletes of the
  owner. It never changes the files of the other app.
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

## The list in Marion Code

The sidebar shows the sessions with the threads (`components/sidebar/useSidebarDesktopSessions.ts`). A
session is one row: a session row, or its thread after the owner opens it. `desktopSessionOfThread` joins
the two, also for thread ids that end in `:2` and for `import:` ids.

- The sort menu (`SidebarSortMenu.tsx`) has two switches: desktop app threads (on) and terminal threads
  (off). It also has the place of these rows: in the thread list, or in their own group.
- A row sorts by its last message, in steps of 10 minutes, so rows do not move at each message. An opened
  thread keeps that time in `unsettledAt`.
- Helper sessions show below their parent. They open as a page to read, not as a thread.
- Archived rows show in the Archived group. An answer in an archived chat puts it back in the list.
- Delete only hides the session in Marion Code. Undo shows it again, with its thread.
- The list asks for changes every 15 seconds while the sidebar shows.

## How a reply goes

A reply goes to the same chat. Two programs that write to one session at the same time lose messages
without an error, so Marion Code writes only when no other program uses the session.

1. `DesktopSessionContinuer` reads the session and selects a folder (`sessionPlace`).
2. `POST /api/marion-agent/desktop-sessions/open` opens the thread `desktop-session:<provider>:<id>`. The
   thread has the native id of the session, so the provider resumes that session. The call also brings in
   what the other app wrote after the last call. `origin` on each message says which program wrote it, so
   the messages of Marion Code do not show two times.
3. The reply goes to that thread through the usual dispatch. `DesktopSessionGate` decides when it starts.
   Until then, the reply waits in the queue of the thread.

| State | Claude | ChatGPT (Codex) |
| --- | --- | --- |
| No other program has the session | The reply starts | The reply starts |
| Loaded, but idle for 10 seconds | Marion Code closes only the background process of that session, then the reply starts | The reply waits. One process holds all threads, so it cannot be closed for one of them |
| Working | The reply waits | The reply waits |
| Not known | The reply waits | The reply waits |

Marion Code closes a process only when it is sure which program it is. `checkRecords` compares the start time
that Claude wrote in the session record (`procStart`) with the start time of the process that has this pid
now. A record that a crash left behind does not count. When the start time cannot be compared, the reply
waits and nothing is closed.

An idle session also counts as working while it has a command in the background, a helper, or a wake-up or
timer that is still ahead (`claudeSchedules.ts` reads these from the transcript).

After a turn, Marion Code lets go of the session in about one second, so the other app can use it again.

The Claude app starts a new process at once when the closed session is on its screen. That process read the
session before the reply, and the next message in it would drop the reply without an error. Thus
`desktopReplyWaker.ts` looks every 2 seconds for idle processes of the Claude app that are older than the
last reply (`refresh` in `nativeSessionHold.ts`) and closes them one time. The app then reads the session
again. The Claude app can show "Session was interrupted" for a moment, and shows the messages of Marion Code
only after it loads the session again. When both programs get a message at the same time, the thread shows a
notice (`overlapNotices`).

A reply that waits for the other app goes on to wait after a restart of Marion Agent
(`ProviderRuntimeRecoveryService.ts`). When the restart cuts a turn of Marion Code, the queue of that
thread stops, as in each other thread, and the owner resumes it.

When a resume fails, the turn fails. Marion Code never starts a new empty session in its place.

While the thread is open, the page asks for changes every 2.5 seconds (`useDesktopThreadBanner`, operation
`thread` with `follow`). `follow` never makes a thread, so a check cannot bring back a deleted chat. The
banner has two actions:

- **Make a copy** makes a fork (`desktop-app:` thread). Replies there do not go to the other app.
- **Take over** (Claude only) asks first, then stops the other process also when it works.

A rename, an archive or a delete stays in Marion Code. A reply to a thread that is archived in ChatGPT
takes it out of the archive there, because Codex can only resume an active thread.

### Replies that go to a copy

`POST /api/marion-agent/desktop-sessions` makes a copy with the messages, the model and the effort. A reply
uses it when the folder of the session is gone, and always for Antigravity. The Antigravity app keeps a
conversation in memory after it closes the file, does not refuse a second writer, and then overwrites the
messages of the other program. There is no signal that one conversation is free.

The thread id of a copy contains the version of the session. The message id of a reply stays the same
until it is sent, so a second try cannot send it two times. `desktop-session-continuations-v1.json` in the
data folder keeps the links, and the list hides the copies. The approval settings of Marion Code apply to
each thread. When Marion Code does not start, the view keeps the text and shows the error.

## Test

`bun scripts/external-sessions-e2e.ts` runs the service on made-up sessions with made-up programs.
`bun scripts/external-sessions-fixture.ts write <folder>` writes the same sessions for the dev app. Start
the dev app with `MARION_EXTERNAL_SESSIONS_HOME=<folder>`, and also with
`MARION_DEV_MARION_CODE_HOME=<folder>` to test replies. Without it, the dev app reads an empty folder
and never the sessions of the owner.
