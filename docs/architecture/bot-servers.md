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
version. The two versions are always equal, so there is no second protocol and no version table. The Mac
updates the other computer before it opens a link.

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

## Move of a bot

A move copies the rows and files of a bot with the same ids. The "Instance transfer" archive is not used:
it makes new ids and drops queues, reactions and secrets.

Rules that protect the data:

1. The bot must be idle, with no open request to another bot. Its deliveries and routines are blocked
   first, so nothing changes during the copy. New messages wait in the queue and move with the bot.
2. Both computers must have the same database version.
3. The files go to a staging folder on the target. Each file and each table has a hash or a count in the
   manifest, and the target checks all of them before it changes anything.
4. The target checks each primary key and each unique key first. It stops when one exists. It never uses
   `INSERT OR IGNORE`, because that hides a loss.
5. All rows go in with one transaction. `orchestration_events.sequence` gets new numbers, and the columns
   that hold such a number get the same new numbers.
6. `AgentStore` and `MailboxStore` keep their state in memory and delete rows that they do not know. So
   the target writes the rows before these stores load, at the start of the app.
7. The source keeps the bot as a safety copy that cannot run. It changes the bot to a safety copy only
   after the target has reported a complete import. Until then the source stays the owner.
8. A journal on both sides names the step. After a power cut the source asks the target which side has the
   bot, so there are never two running copies and never none.

What stays on its computer: channels, workflows, CRM data, connections, provider sign-ins and shared
tables. The move lists each reference that stops working before it starts.

Secrets are encrypted with the key of one computer. The source decrypts them, the SSH connection carries
them, and the target encrypts them again. They are never in a log or in the manifest.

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
