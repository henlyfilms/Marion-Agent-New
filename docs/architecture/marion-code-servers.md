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

The tunnel holds a session on its standard input. It ends with the app, also after a crash.

## Move a chat

A chat moves whole and keeps its id. The code is in `apps/server/src/servers/move/`.

| Part | Role |
| --- | --- |
| `ChatMove.ts` | One computer's side: packs a chat, takes one in, and settles its own part after a restart. |
| `chatMoveHttp.ts` | The routes `/api/marion-agent/chat-move/*` on each server, and the client for them. Only a session with the subject `ssh-owner` and `access:write` may call them. |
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
  ignores (not the folders that a project builds again), links, schedules of the chat, other local branches
  with commits that no remote has, and stashes. Sign-ins never move. What Marion finds only while it packs is
  in `late`, and the window says it at the end.
- Private files do not go along by any path: not from the work tree, the index, a saved state or a helper chat.
  A saved state gets a new commit without them. A state that Marion cannot clean stays here, and the list says
  so. A private file that is already committed on the branch goes along, because it is part of the Git history.
- A file here that Git ignores is never overwritten. When the arriving work has a file at that place, the chat
  gets a new worktree. A plain folder takes only the files that changed on the other computer.
- A session file here that another program continued is copied to the safety folder before it is replaced.

### One live copy

1. The first computer refuses a chat that works, then closes it (`departing`) and packs it.
2. The parts go over with a size and a SHA-256 for each.
3. The first computer seals the move. From here it does not open the chat again by itself.
4. The other computer puts the files in place and stores the rows in one database transaction. This
   transaction is the commit point.
5. The first copy becomes read-only (`departed`) and names the other computer.

Before step 3, an error or a cancel opens the chat where it was. If that computer does not answer,
the broker keeps asking it. After step 3, only the other
computer's answer decides: the broker asks again until it gets one, also after a restart. Commit and cancel
give the same answer when they are repeated. A computer that stopped in step 4 takes the half-placed files,
the new project and the new folder back when it starts. If a file cannot be put back, its older version stays
in the safety folder and the error names that folder.

After a restart of the Mac in steps 1 to 3, the broker first asks the other computer if it has the chat. Only
after a "no" does the first copy open again. So the chat stays closed while that computer does not answer.

SQLite does not wait for the disk at each commit (`synchronous = NORMAL`), so a power loss can undo the last
ones. `flushCommits` in `persistence/durable.ts` waits for the disk at the few steps that decide where the chat
is: seal, commit, finish, release and cancel. Normal chat writes do not become slower. If the first copy opened
again although the other computer has the chat, `finish` closes it. If it also went on, both copies stay open
and the window says so.

While a chat moves, Marion refuses to delete it or to go back to an older state. The seal refuses when the chat
or its session file changed after the packing. Packing can take longer than one request may wait, so `prepare`
answers null after 20 seconds and the broker asks again. A slow transfer keeps its move alive.

A return replaces the old copy only if that copy did not change since it left, in Marion or in the session file
of the provider. If both changed, Marion refuses and mixes nothing. `chatContent` compares messages, runs and
turn items, not table columns, so an update of Marion between the two moves does not block the return. Both
computers must have the same table layout and the same newest migration; the installer keeps them on the same
version.

The number of a move names a folder, so `ChatMoveId` refuses all but letters, digits and `-`.

Nothing starts on the other computer because a chat arrives. It gets one `thread.created` event for each chat.
The relay to phones skips it, and an open window loads the chat again.

### Who may move a chat

The Mac gets its pairing code through SSH from `auth pairing create --ssh-owner` on the other computer. The code
gives a session with the subject `ssh-owner`. No request over the network can choose the subject, so a paired
phone, a website or a linked server gets 403. A paired phone with terminal rights can still run commands on
that computer.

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

The chat waits and says so. New messages stay in the queue on the Mac and go out in order when the server
answers. Marion Agent never starts the same message on two computers.

## Steps that need a Mac

Setting, with a warning for the second value:

- **Ask the Mac or wait** (default): the step runs on the Mac when it is open, and waits when it is not.
- **Do without**: the agent gets the answer that this tool is not available.
