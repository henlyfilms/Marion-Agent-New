# Bots on another computer

A bot can live on the Mac or on another computer of the owner, such as a Linux laptop. It lives on one
computer at a time. The other computer can hold a safety copy that never runs.

Marion Code chats on another computer are a different feature: [Marion Code servers](marion-code-servers.md).

## Parts

| Part | Place | Job |
| --- | --- | --- |
| Server mode | `src/main/server-mode.ts` | Marion Agent on Linux without a window, a tray or an updater. `MARION_SERVER=1` starts it |
| Link | `src/main/computers/computer-link.ts` | One socket from the Mac to the other computer, with calls, events, uploads and files |
| Tunnel | `src/main/computers/` | SSH carries the link. The other computer opens no port to the network |
| View | `src/preload/` | Sends the calls of the page to the selected computer |

## The other computer runs the same app

The other computer runs the files of the installed Mac app on the Linux build of the same Electron
version, so there is no second protocol and no version table. The Mac updates the other computer before it
opens a link. If a bot works there, the update waits: the app on that computer answers on
`/__marion/working`, only for the session of the link. The Mac asks again after each answer and every 10
minutes. Until then the link works, but a bot can move only when both database versions are equal.

## Link

The link uses the wire format of the phone (`packages/contracts/src/phone-wire.ts`). It has its own
session, so "Unpair all" for phones does not cut it. The session is in a file that only the user account
on the other computer can read, and the Mac reads it through SSH.

A lost link connects again with growing waits. The other computer replays the missed events, or sends a
full refresh when it no longer has them.

A call that was sent, but got no answer, fails with "sent". The Mac must not send it again without the
same message id, because the other computer may have done the work.

## One view, one computer

The page shows one computer at a time. `computers.call` takes the channel and the payload of a normal
call and sends it to the selected computer. `computers.event` brings the events of that computer.

- The lists of two computers are never merged. Layout revisions, limits, model lists and provider states
  stay correct, because each computer owns its own.
- The preload changes computers, not the main process. The Mac window and the phone can look at different
  computers at the same time.
- Channels of the window, the Dynamic Island, the updater and the app settings always stay on this
  computer. The list is in `packages/contracts/src/computer-routing.ts`.
- A call from another computer is never sent on, so two computers that link to each other make no loop.

The sidebar shows the bots of the other computers as a short list that the main process keeps, also when
the other computer is off. A press on one selects its computer and opens the bot.

## Messages for a computer that is away

A message to a computer that is not reachable goes to `computers-outbox-v1.json` on the Mac
(`src/main/computers/outbox.ts`). It goes out in order when the link is back, with the same
`clientMessageId`, so a message whose answer got lost is not doubled. A refused message stays with its
reason until the owner removes it. After a restore on the Mac, the waiting messages go to the bot there.

The Mac sends a ping every 10 seconds. After 25 seconds without a byte it ends the link and connects again.

## Files

- Attachments to a bot go through the link as bytes, never as a path of the Mac.
- Open and Save fetch a file with SSH into a folder of opened files on the Mac (`linked-file.ts`).
- Calls that need a window or a folder on the other computer are refused with a clear text
  (`needsOwnWindow` in `computer-routing.ts`).
- The Mac sets the headers of each file itself (`other-computer-file.ts`). It never takes a security header
  from the other computer.

## Rights of each side

- A window of the Mac can also run the `DESKTOP_ONLY` calls of the selected computer, such as to show a
  password. An iPhone cannot, also not through `computers.call`.
- To copy a password of the other computer, the Mac reads it and writes its own clipboard.
- The Dynamic Island and the agent dock send an answer or a message to the computer where the bot lives
  (`actions-elsewhere.ts`).
- A page that the other computer wants to open, such as a provider sign-in, opens on the Mac. It must be
  `https`, and the owner must have pressed a button that opens a page there in the last 2 minutes. Each
  press opens one page (`expected-pages.ts`).

## Move of a bot

A move copies the rows and files of a bot with the same ids. The "Instance transfer" archive is not used:
it makes new ids and drops queues, reactions and secrets.

| Part | Place | Job |
| --- | --- | --- |
| Rows | `src/backend/agent-move/` | Packs, checks and adopts the rows of one bot. `MOVED_TABLES` lists each table |
| Package | `src/main/computers/bot-package.ts` | Workspace, session files and a manifest with a hash for each file |
| Station | `src/main/computers/move-station.ts` | The steps on one computer. Both computers have the same station |
| Conductor | `src/main/computers/bot-moves.ts` | Only the Mac has it. It calls the two stations in order |

The folders are in `bot-moves/` in the user data: `outgoing`, `incoming`, `away` (safety copies), `home`
(places in channels and the learned state that wait for the bot) and `set-aside` (old copies, never
deleted by the app). `state-v1.json` names each open move, each safety copy and the move number of each bot.

The **move number** (`hop`) of a bot goes up by one at each arrival and each restore. It is in the manifest
and on both computers. If two computers have the same bot, the one with the lower number has the old copy.
The conductor puts that copy into `set-aside`, and it never runs again. The order of clocks plays no part.

Each open move names its other computer. So a check of one computer never touches a move with another one.

1. **Report**: both computers must have the same database version, and only one may have the bot.
2. **Pack** (source): the bot must be idle. Its deliveries and routines stop first. New messages wait in the
   queue and move with it. A fingerprint of its rows goes into the manifest.
3. **Transfer**: `tar` through SSH, into a folder with the ending `.partial` that gets its name at the end.
4. **Receive** (target): checks the hash of each file, the count of each table and each unique key, before it
   changes anything.
5. **Release** (source): the point of no return. If the fingerprint or a file changed, the move stops here
   and the bot goes on at the source.
6. **Adopt** (target): files first, then all rows in one transaction, then the live stores.
   `orchestration_events.sequence` gets new numbers.
7. **Finish** (source) and **settle** (target): the package at the source becomes the safety copy.

Before each step that the other side builds on, the files, the folders and both databases go to the disk
(`fsync` and a full checkpoint). A power cut cannot leave a step that is written down but not done. The steps
`leaving` and `restoring` mark work that a restart does again.

A move that stops before step 5 is cancelled, and nothing changed. After step 5 each side knows its step.
When the link is back, the conductor reads both and completes the move. A bot in this state does not run on
either side. The owner can press "Keep it here". Messages to a bot that moves wait in the outbox and go to the
computer where it arrives.

**Safety copies**: for each bot on the other computer the Mac keeps a copy. It gets a new one 15 seconds
after a finished answer, when the link comes online, and every 10 minutes. The new copy is complete and
checked before it replaces the earlier one. The keys of the bot come with it. A mark of the files, missions and
learned state (`contentMark`) shows changes that no chat event shows.

If the other computer went back to an older state, a new copy can miss work that the earlier one has. Then the
earlier copy goes into `set-aside` instead of away (`copy-continuity.ts`). The same check runs when a bot comes
home. The app on the other computer never makes a bot from an unknown id, so a waiting message cannot bring
back a deleted bot as an empty one.

**Restore** starts the safety copy on the Mac. It works when the other computer is not reachable, and when
that computer is there but no longer has the bot. When the computer is back, its bot is packed into
`set-aside` there before anything else, so its later work is kept, but it does not run. A copy from an older
database version is brought to the newest version first (`agent-rows-upgrade.ts`). If a package that arrived
during a stopped move cannot be used, Restore uses the safety copy. Routines that were due in the meantime
follow their own setting for missed runs.

A bot that the owner deletes in the Mac window takes its safety copy along. If a bot is gone from the other
computer for another reason, the sidebar shows its copy with "Restore" and a button to delete the copy.

What stays on its computer: channels, workflows, CRM data, connections, provider sign-ins and shared
tables. The dialog lists each reference that stops working before the move starts.

Secrets are encrypted with the key of one computer. The source decrypts them, the SSH connection carries
them, and the target encrypts them again. They are never in a log or in the manifest.

## The same settings everywhere

`src/main/computers/shared-settings.ts` keeps these settings equal: the profile, language, look, model
defaults, Full access, and the memories and skills for all bots. The Mac remembers the last shared state of
each computer, so it knows which side changed.

- A change on one side goes to the other. When both changed, the Mac wins. The color palette is not shared,
  because its file is only on one computer.
- The Mac decides about Full access, the memories and the skills for all bots. The window of the Mac always
  changes those of the Mac. From the other computer only "off" for Full access comes back. An entry that
  exists only there stays there. An entry that the Mac removed is removed there.
- A computer that is not set up yet only receives. So a new or repaired computer cannot empty the Mac.
- If a list of the Mac that had entries is suddenly empty, it is filled again, only with entries that it had.
  If the owner emptied the list, the Mac keeps a note of that, and the other computers empty theirs too.

## iPhone without the Mac

The other computer serves its own phone page through its own Tailscale name. Settings > Computers >
"iPhone without this Mac" shows its code. Its Home Screen name has the name of the computer. The phone
shows the bots of that computer, also while the Mac is closed.

## Steps that need the Mac

A bot on another computer can ask for one shell command on the Mac. Each computer in Settings > Computers
has the setting "Steps that need this Mac":

- **Ask the Mac or wait** (default): the bot has the tool `mac_step`. If the Mac is closed, the request
  waits.
- **Do without**, with a warning: the tool is not there, and the bot knows that no Mac is available.
  Requests that are already open stay open.

The Mac keeps the setting with the computer and sends it each time the link comes online. The other
computer keeps it in a file, so it also holds while the Mac is closed. Only server mode offers the tool.
Messages from outside chats, team members, channels and unknown senders cannot ask, as with Gmail.

| Part | Place | Job |
| --- | --- | --- |
| Tool | `src/backend/agent/mac-step-tool.ts` | Checks the request, and writes the texts for the bot |
| Requests | `src/main/computers/mac-step-asks.ts` | Keeps the open requests in `mac-step-asks-v1.json` on the other computer |
| Channel | `src/main/computers/mac-step-channel.ts` | `computer-link:mac-step`. Only the link server answers it, never the phone server |
| Mac side | `src/main/computers/mac-steps.ts` | Reads the open requests, checks an answer, and sends results |
| Decisions | `src/main/computers/decided-mac-steps.ts` | One file for each decided request in `mac-steps/` on the Mac |
| Process | `src/main/computers/mac-step-process.ts` | Runs the command and ends its process group |
| Card | `src/renderer/src/features/servers/MacStepCards.tsx` | Shows the request above the workspace, whichever computer is selected |

1. `mac_step` returns at once. The request belongs to a bot and a chat. It closes when the bot is deleted
   or moved, when the chat is closed, and when the owner stops the chat.
2. The other computer only says that something changed. The Mac then reads the list, decodes it strictly,
   and takes at most 20 requests. It keeps the first text of each request. If the text changes later,
   "Allow once" goes off.
3. The card shows the full command, the folder and the reason, and marks characters that are hidden, that
   change the order of the text or that look like other letters. "Allow once" works after one second, so a
   card that just appeared cannot catch a click.
4. "Allow once" sends the text that was shown. The main process compares it with the open request, and asks
   the other computer if the request is still open with the same text.
5. The Mac writes the decision to a file before it starts the command, and the file stays. A decided
   request never starts again. If the app closes while a step runs, the result is "unknown".
6. The command runs in the owner's login shell, in the home folder if the request names no folder. It gets
   a short list of variables and nothing else from the environment of the app. The limit is 10 minutes. At
   the limit, on Stop and when the app closes, the full process group ends. A small guard process ends it
   also when the app crashes.
7. The exit code and the last 8000 characters go to the other computer until it confirms them. They
   continue the chat as a message to the bot, on the same path as a late Builder result. Then the Mac
   removes the output from its file.

A phone and the other computer cannot allow, start or stop a step: `computers:answer-mac-step` and
`computers:stop-mac-step` accept only the main window and the chat windows of the Mac.

Limits:

- A process that leaves its process group, such as an app that `open` starts, stays open after the step.
- A result for a chat that is closed or moved in the meantime is not kept. A stop of the chat does not stop
  a command that already runs: use Stop on the card.
- There is no notification. The card does not show while Settings or Marion Code covers the workspace.
- With two Macs that use the same computer, both can allow the same request.
