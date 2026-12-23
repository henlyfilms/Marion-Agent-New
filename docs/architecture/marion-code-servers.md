# Marion Code on another computer

A Marion Code chat can run on another computer, called a server. The Mac then only shows the chat. The
first server is a Windows laptop with Ubuntu in WSL2; to Marion Agent it is a Linux computer with SSH.

## Parts

| Part | Place | Work |
| --- | --- | --- |
| Marion Code server on the Mac | `marion-code/apps/server` | Installs and starts the other server, holds the SSH tunnel |
| Marion Code server on the server | `~/.marion-server/versions/<id>` | Runs the chats, the provider CLIs and the terminals |
| Window | `marion-code/apps/web` | Connects to both servers and shows their chats in one list |

The window does not open SSH itself. It asks the server on the Mac through `SshEnvironmentGateway`, which
has three operations: `provision`, `prepare` and `disconnect`.

## Install and start

1. Read the system and the processor of the server. Only Linux with glibc, on x64 or arm64, is supported.
2. Send the bundle when the server does not have this version. The JavaScript is the same on each system,
   so the app ships only the packages that differ (about 12 MB compressed for each Linux processor).
   The voice packages stay out: dictation runs on the Mac.
3. Unpack into a new folder, check it, then point `current` at it. An interrupted copy never becomes
   `current`.
4. Run it as the systemd user service `marion-server`, on loopback only. `loginctl enable-linger` keeps it
   running when nobody is logged in, so work continues while the Mac is closed.
5. `SshEnvironmentManager` finds the running server through its runtime record, opens the tunnel and gets a
   pairing token. It never replaces a server that it did not start.

A new version is installed only when no chat works on that server. Until then the old one keeps running.
Messages that only wait in a queue do not block an update.

An update never puts chats at risk (`packages/ssh/src/install.ts`):

- Each file of the bundle has a checksum. A copy that does not match is removed before anything changes.
- The database and settings are copied to `before-update` while the old version is stopped.
- If the new version does not answer, or systemd gives up on it, the old version and that copy come back.
  Settings shows that the last update did not start.

The tunnel holds a session on its standard input. It ends with the app, also after a crash.

## Move a chat

A chat moves whole and keeps its id. The code is in `apps/server/src/servers/move/`.

| Part | Role |
| --- | --- |
| `ChatMove.ts` | One computer's side: packs a chat, takes one in, and settles its own part after a restart. |
| `chatMoveHttp.ts` | The routes `/api/marion-agent/chat-move/*` on each server, and the client for them. They need `access:write`. |
| `ChatMoveBroker.ts` | The Mac leads each move, also one between two servers. The Mac always connects, so no server needs a way to the Mac. |
| `chatMoveBrokerHttp.ts` | `/api/marion-agent/servers/move/*`: check, start, status and cancel. Only the window in Marion Agent may call them. |
| `state/chatMove.ts`, `useChatComputers.ts` (web) | The picker in the composer of a started chat, the question, the progress and the errors. |

What goes along: all stored rows of the chat and of its helper chats, the older messages of the chat that it
was branched from, the attachments, the session files of Claude and Codex, the saved states (checkpoints), and
the project files. The unit is the stored rows, not the event log, because the server deletes old events
after about a day. `MOVED_TABLES` and `TABLES_THAT_STAY` in `chatMoveRows.ts` name each table with a chat id.
A test fails when a new table is in neither list.

- Git projects travel as a bundle with the commits that the other computer does not have, and with the
  uncommitted and new files. A project that is already there gets a new worktree for the chat.
- A folder without Git travels as an archive: at most 500 MB and 20,000 files.
- On the way back, the original folder goes forward in place if it is still as the chat left it. If it is
  not, a Git project gets a new worktree, and a plain folder keeps the older files in
  `<userdata>/chat-moves/<move>/safety`. The window then says where they are.
- These stay and the window lists them first: files with keys or passwords (`privateFiles.ts`), files that Git
  ignores (not the folders that a project builds again), links, and schedules of the chat. Sign-ins never move.

### One live copy

1. The first computer refuses a chat that works, then closes it (`departing`) and packs it.
2. The parts go over with a size and a SHA-256 for each.
3. The first computer seals the move. From here it does not open the chat again by itself.
4. The other computer puts the files in place and stores the rows in one database transaction. This
   transaction is the commit point.
5. The first copy becomes read-only (`departed`) and names the other computer.

Before step 3, an error, a cancel or a restart opens the chat where it was. If that computer does not answer,
the broker keeps asking it. After step 3, only the other
computer's answer decides: the broker asks again until it gets one, also after a restart. Commit and cancel
give the same answer when they are repeated. A computer that stopped in step 4 takes the half-placed files
back when it starts.

A return replaces the old copy only if that copy did not change since it left, in Marion or in the session file
of the provider. If both changed, Marion refuses and mixes nothing. Both computers must have the same table
layout; the installer keeps them on the same version.

Nothing starts on the other computer because a chat arrives. It gets one `thread.created` event for each chat.
The relay to phones skips it, and an open window loads the chat again.

### Limits

- Chats that belong to the Claude or ChatGPT desktop app stay on the Mac, because that app needs them.
- A phone cannot start a move yet.
- Between steps 3 and 5 the chat stays closed while the other computer does not answer.

## Safety

- The server listens on `127.0.0.1`. The only way in is SSH, or a device that the owner paired.
- Marion Agent uses the SSH keys and the host keys of the owner. It never turns off the host key check and
  never saves a password.
- Sign-ins do not move. The owner signs in to Claude and ChatGPT on the server one time.
- A chat lives on one computer at a time. After a move, the copy on the other computer is a safety copy that
  opens only with a button.

## When the server does not answer

The chat waits and says so. New messages stay in the queue on the Mac, also after a restart and with their
attachments, and go out in order when the server answers. The owner can edit or remove a message that
waits. Marion Agent never starts the same message on two computers.

## Steps that need a Mac

A chat on another computer can ask for one shell command on the Mac. Each computer that the Mac reaches
through SSH has the setting "Steps that need this Mac", in its own server settings (`macSteps`):

- **Ask the Mac or wait** (default): the agent has the tool `mac_step`. If the Mac is closed, the request
  waits.
- **Do without**, with a warning: the tool is not there, and the agent knows that no Mac is available.

Only a background service that is not on macOS offers the tool, and only to the agent of the chat itself.

1. `mac_step` returns at once. The request is a turn item of the chat on that computer (`MacSteps`), so it
   stays after a restart. Stop, settle, archive, rollback, delete and a move of the chat close it.
2. The card shows the full command, the folder and the reason. It marks characters that do not show or that
   change the order of the text. It keeps the first text that it showed: if the other computer changes the
   text later, "Allow once" goes off.
3. "Allow once" first asks the other computer if the request is still open. Then the window sends the text
   that it showed to the Mac's own server (`servers/step/*`, guarded by `refuseCaller`). The other computer
   cannot start a step, and a phone or a different website cannot allow one.
4. The Mac's server writes the decision to a file (`DecidedMacSteps`) before it starts the command, and the
   file stays. A decided request never starts again. If Marion closes while a step runs, the result is
   "unknown".
5. The command runs in the owner's login shell, in the home folder if the request names no folder. It gets a
   short list of variables and nothing else from the environment of the server. The limit is 10 minutes. At
   the limit, on Stop and when Marion closes, the full process group ends. A small guard process
   (`guardProcessGroup`) ends it also when the Mac's server crashes or is killed.
6. The window sends the result (exit code and the last 8000 characters) to the other computer until that
   computer has it. There it becomes a message that continues the chat.

Limits:

- A process that leaves its process group, such as an app that `open` starts, stays open after the step.
- A result for a chat that is closed or moved in the meantime is not kept.
- The sidebar does not mark a chat that waits for a Mac step.
