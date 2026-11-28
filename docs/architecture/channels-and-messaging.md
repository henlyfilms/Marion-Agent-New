# Channels and messages

## Android notifications

An Android phone gets the same notifications in the same conditions, through Firebase Cloud
Messaging. Android has no Live Activity, so the host does not check one. The phone registers with
every connected server that supports `push-notifications-android-v1`
(`POST /v1/push-notifications/android-registration`): the Firebase token of the app, the secret of
that host, the language, the level, a mute end, the preview switch, and the sound. A registration
always has a token. `PushNotificationService` keeps it in the same file, as an entry with
`platform: "android"`; a host from before this capability drops such an entry when it reads the file.

The host sends the sealed notification to `POST /v2/remote/hosts/:hostId/android-notification`. The
Worker checks the credential, the notification limit of the host and the session, as for an iPhone.
It signs an OAuth token with the Firebase service account key (`FCM_SERVICE_ACCOUNT`) and sends a
high-priority data message with `sealed` and, unless the notification is silent, `sound`. It stores
and logs nothing. Firebase answers `UNREGISTERED` or `SENDER_ID_MISMATCH` for a token that no longer
reaches the app, and the Worker answers `410`, which removes the registration.

`MarionMessagingService.kt` (`apps/mobile/modules/android-notifications`) gets the message, also
while the app does not run. It opens the seal with the keys that the app writes into
`push-notifications.json` in its files folder, and gives the notification to `expo-notifications`,
so a tap reaches the app as on iOS. Android plays the sound of the notification channel, so the app
makes one channel for each sound (`android-notification-channels.ts`), and the service picks the
channel of the sound in the message.

Notifications only inform; they have no buttons on either platform. An answer from a button would
have to reach the computer over the WebRTC connection of the app, which Android does not let a
closed or frozen app build: React Native stops its timers and its view updates in the background,
and the web view that holds the connection does not connect again after Android froze the app.

## Shared channel chats

Channels are separate from sidebar sections. A channel has one host, a purpose, participating agents,
a selected lead, and linked agent conversations. Agent membership selects who can receive work.
It does not restrict human access: each authenticated server member can read and use its channels.
The Electron app provides the channel interface. A creation dialog provides member search and optional
coordination settings. The chat shows each author and keeps settings in a side panel. Channels use the sidebar
context menu for management and have no Pause or Resume controls. The mobile app has its own channel
interface (see below).

`ChannelStore` stores the canonical transcript, channel configuration, tasks, assignments, summaries,
execution threads, and human read positions in SQLite. Migration 18 adds these projections without
changing existing agent data. Channel commands use the orchestration log and command receipts.
Messages have stable IDs and per-channel sequences. A channel projection can be rebuilt from its events.
Archiving stops channel work and retains its records. Restore makes the chat available for new messages again. Neither action removes agents or linked conversations. The sidebar calls archiving "Delete". On desktop and web, the row menu in Deleted channels restores a channel; it shows to the people who can delete one.

A channel can have a picture. `channel_json` keeps an optional icon (`{ name, hue }`) and an
optional `imageUrl`. A channel save keeps both when its draft has no `icon` key. The image is a file
for each version under `userData/avatars/channels/<sha256(channel id)>/`, served as
`marion-avatar://channel/<id>?v=<version>&type=<mime>`. `ChannelService.setImage` writes the new file,
commits the URL, and then removes the old file. Archiving keeps the file; only the permanent
delete of the channel records removes the folder. An icon or
color choice removes the image. A name or hue that this version does not know shows the member
faces or the default color. The channels-v1 Team API codec keeps only its released fields, so a
client without `channel-picture-v1` shows member faces. A client with it reads and edits the picture
through the host (see below).

Each channel-agent pair has a separate execution thread in `projection_threads`. The normal agent
thread is never replaced. Provider sessions, turns, questions, approvals, attachments, compaction,
and restart recovery use the explicit execution thread. These internal execution records do not
create extra navigation entries. The per-agent drain scheduler remains the authority for work.

`ChannelService` selects the owners of a request. A selected recipient has priority, followed by the
task attached to a reply, a reply to a member message that has no task, a clear follow-up to the sole
open task or to the open root tasks that several members own for one request, and a channel with one
available member. These selections use no model. Other requests use
the lead's provider, model, and reasoning setting in a separate session with no work tools. The
request supplies the accepted result schema and the channel summary in place of the transcript.
Routing selects each member whose role or area the request touches, and only those (`agentIds`). A
request in the area of one member goes to that member. A request that tells one member to get parts from
other members or to combine their answers goes to that member only, and it gives out the parts. A greeting, a question about the channel, an
unclear request, or a request in the area of no member goes to the lead only (the prompt names the
lead), and the lead can ask the person in its own reply. A request for opinions or feedback on shared work goes to each member whose area gives a
different view, and a request to the whole group goes to all of them. Each selected member gets its own root task for the same request message, answers in its own reply, and
gets the request's attachments; its packet names the other members that answer, but does not carry
their replies to that request, so each member gives its own view. This stays true after a typed
"continue" makes the follow-up the request of a task: the replies count from the first request. After
the member wrote its own complete reply or result (not commentary), a follow-up gets the other replies, so it can ask about them. The packet cursor stops before the
first reply it leaves out, so a later turn of that session gets it. A member that the
model names but that cannot take work is left out. Invalid or stale routing cannot broadcast a
request. Routing can select an existing task or indicate that a message needs no answer. It cannot
ask a question: the routing model used that outcome to answer the person as Coordinator (#4401). A
model that still returns the old `question` outcome routes to the lead, so the coordinator posts only
routing failures. A message that mentions a member that can take work is never idle: routing that
returns idle gives it to the mentioned members, as a person who is named in a group chat answers.
An existing task that routing selects keeps its instruction, and the new message is its follow-up.
Each selected owner or existing task adds one channel message from the lead, so the selection is
visible and the user can correct it. Deterministic selection adds no message, and a lead that selects
only itself adds none: its reply shows who answers. A routing answer that does not decode goes to the
lead, as an unclear request does. The log gets the answer length and its field names only, not its
text.

A message that opens with agent mentions ("@A @B what do you think?") goes to each mentioned member
that can take work, with no routing turn. A quote tag before or between the mentions does not end
the address, because the composer puts a quote where the caret is. A message that opens with `@everyone` goes to each member
that can take work. `@everyone` is plain text, not a tag; the channel composer's mention picker
offers it. The host reads the address from the text (`leadingAddress`), so a client that sends only
the first mention in `recipientAgentId` reaches all of them, and the Team API wire does not change.
A message that opens with typed "@Name"s and no tag ("@Ana @Ben, ideas?") goes to each member with
that exact name (case-insensitive, the longest name wins), also with no routing turn. The host reads it; the contract
parser does not change. A routine run reads its text in the same way. A request to more than one
member does not continue the task of the message it replies to. "continue" (or "resume", "go on",
"keep going") continues each stopped root task of the newest request that has one. A failed root
task continues only when no root task is stopped. When the message has a recipient, that member's
own stopped (or else failed) task continues first. Older open work does not block it, and a member
that still works stays as it is. A resumed task keeps its instruction; the dispatch and the packet
add the new message as a follow-up line. A child task gets the follow-up only when the message
replies to that task, because a new child task has the request of its parent. A request that needs routing in a channel with no lead stops with the reason
`channelLeadRequired`. A save that sets a new lead queues these requests again, and the lead routes
them. A lead change does not move a task that already has an owner. The member packet names the lead
(`leadAgentId`).

Channel tools retrieve history, assign a child task, transfer ownership, and report results. The
runtime supplies channel and caller identity. A child keeps its parent owner; a transfer changes it.
Only assignments and awaited results start turns. Completed child results are combined before the
owner returns. `channel_assign` and `channel_transfer` refuse a member that answers the same request in a root
task of its own: another task made it post the same answer again (#11082). The limit is eight automatic assignments per root request and two active assignments
per channel (`CHANNEL_PARALLEL_LIMIT`).

An agent can also give work to a channel from another conversation, such as its direct chat with
the user. `list_channels` lists the open channels with their lead and members.
`send_to_channel` posts one request (`ChannelService.handoff`): a complete brief, optional
recipient agents, and optional file paths that the channel copies as attachments. The message has
the sending agent as a member author with the id `agent:<agentId>`. The assignment of a root task
from it starts with "Request from Marion Agent teammate <name> (<agentId>)" (`assignmentText`), so the
member does not read the agent's words as the user's. A follow-up under that line names its
sender, such as "Follow-up from the user". Routing is the same as for a person's request: each named recipient and each opening @mention gets a root task, and with none the
lead routes it. A channel without a lead refuses a request that names nobody
(`channelLeadRequired`). The command does not go through `parseChannelCommand`, so no client can
post as an agent. The tool call id gives the operation id, so a retried call posts no second
message. Inside a channel task, `send_to_channel` is refused; use `channel_assign` or
`channel_transfer`. It is also refused in an external chat thread and in a turn that answers a
teammate request from one (`answersMessagingRequest`): the channel result comes back to the agent,
not to the external chat, so the person would get no answer (#6160).

The result of each root task comes back to the sending agent as a teammate reply
(`ChannelRequestReturns`). When a root task of an `agent:<agentId>` request becomes completed,
failed, cancelled or paused, the channel `changed` hook queues one mailbox message from the task owner (or
the lead) to that agent, with `replyToMessageId` set to the channel request id and
`expectsReply: false`. The text names the channel and gives the `channel_result` of the newest
assignment of the task, or else the newest completed answer after the request, with its attachments.
A failed or cancelled task gives a blocked note with the task error. A paused task (a person
stopped it, or Marion Agent paused it) gives a paused note that tells the agent not to send the request
again: when the task continues and finishes, a new result comes back. A paused note is not sent
when the task already sent a note and did not run again, so archive or Stop on a failed or paused
task sends nothing. When a person continues the task, its request message changes, so the return
finds the request in the newest `agent:<agentId>` message of the task sources and replies to it. The idempotency key holds the task id, revision and state, so a task that is resumed and
finishes again sends a new result. At start, the tasks that are already finished are marked as
handled, so an upgrade or a restart sends no old results. A send that fails is reported
(`channel_request_return_failed`) and is not tried again. A request sent from a side thread keeps that
thread's id (`senderTaskId` on the request message), and the reply goes to that side thread while it
is open. The reply goes to the main chat of the agent when the request came from the main chat, when
the side thread is archived or deleted, and for a request sent before this id was kept (#15476). When
the owner (or the lead) is the sending agent, the result is a message from that agent to itself. Its
prompt calls it the result of the agent's own channel request, the chat shows it once as the incoming
card, and a restart during its turn queues it again one time, as for a teammate result. No result is
sent when one of the two agents was deleted. When the lead moves a request into an open
task, the request message gets the `taskId` of that task, and the cancelled routing task (it has
no owner) sends nothing; the open task sends the result. Each member task of a request with more
than one recipient has an owner, so each one sends its own result. The agent asks the members with `send_message`, whose answers come back. On desktop, a person can do the same by hand: "Send to channel" on a message of
an agent chat opens the channel with the message text in its composer. Attachments stay behind.

A workflow output with the target `chat-channel` posts its result as a note (`ChannelService.postNote`).
The note has the author kind `coordinator`, the id `workflow:<workflowId>`, the workflow title as its
name, and no task. It starts no task and no member answers it; the members read it later as channel
history. The released channel codecs already accept that author kind, so a joined client and a phone
decode the note. The step id gives the operation id, so a step that a restart resumes posts no second
note. A missing or an archived channel fails the step. Only this computer offers the target, and over
the Team API only an owner or admin can add or change one (`adminNodes` in `route-workflows.ts`).

A member can also change its channel when a person asks: `channel_add_member`,
`channel_remove_member`, `channel_set_instructions`, and `channel_list_routines`,
`channel_create_routine`, `channel_update_routine`, `channel_delete_routine` for the schedule
routines. They act only on the channel of the running task (`channel-management.ts`). The request
message of the root task must have a person as author. A routine run (author id `routine:<id>`),
an agent handoff (author id `agent:<agentId>`) and a request that only an agent wrote are refused, so untrusted run input cannot change the
channel. A member change is a `save` through the command queue, with the draft read from the stored
channel when its turn comes. The caller cannot remove itself or an owner of a task above its own,
and removing the lead clears the lead. An agent that a person adds must be one that person can chat
with, and one they remove must be one they can see: main answers `personAgentLevel` with the level
their own Team API save has (`HostService.channelPersonAgentLevel`). For a team member's request,
the routine tools do not list, make or change a one-time routine, which the Team API does not carry
(`HostService.channelPersonIsRemote`). A retried call finds the
receipt of its change and changes nothing again. Each change
writes a `channel-change` note in the same commit, with the agent as author and a source text that
names the agent, the change and the person. Clients show it as an activity row, and it is not
unread and not in the model packet.

`channel_cancel` lets a member cancel a run that it owns when a person asks, for example when a
newer request replaces it (`ChannelService.cancelOwnRun`). The `taskId` names the root task or one
of its subtasks, and the whole run ends: each task of the run that has not ended becomes
`cancelled`, running turns stop and queued deliveries are cancelled. Other runs, messages and files
stay. It has the same person-request rule as the tools above (`PERSON_CANCEL_REQUIRED`). It refuses,
with `accepted: false`, a run of another owner, the run of the caller's own task, a run that ended,
and a run that a task of another open run depends on, which would then wait for ever. A person can
stop those runs with the channel controls. The cancel goes through the command queue, keeps a
receipt for a retried call and writes one `channel-change` note. The `cancel` command of the
channel controls still accepts only a stopped or failed run. On desktop, each row of the
waiting-for-subtasks list above the composer has Stop, which sends the `stop` command for that
subtask. Its stopped-task card then offers Continue, Reassign and Cancel.

Members can reply to each other (#4847). `channel_reply` takes the id of a message of another member
and a short text (`CHANNEL_REPLY_CHARACTERS`). It posts the text in the shared chat as a reply to
that message (`replyToMessageId`), and gives the author of that message one turn to answer: a child
task of the caller's task, with the reply as its request and instruction. The caller waits for it
as for `channel_assign`: the child is in `dependencies`, so the caller's turn ends `waiting` and the
caller continues with the answer. Without the wait, a member that had to agree on something answered
the person before the other member answered it. The answer of that turn shows as a reply to the
reply message (`capture`, and `channel_result`). Text that the caller writes after its reply in the
same turn folds into the steps of that turn, as text after `channel_result` does: models wrote "I
will report back" there, and the note showed after the answer. `channel-replies.ts`
finds a reply task by its request id prefix (`channel-reply-`), so the change adds no stored field,
no migration and no Team API field. A person's message that resumes a reply task gives it a new
request, so it becomes an ordinary task with the default expected result and answers that person. A
request allows `CHANNEL_REPLY_LIMIT` (2) member replies, counted from the reply tasks of each root
task of that request, whoever writes them: one message to two members shares one limit. A reply
task that fails lets the caller continue without the answer (`settled`), because a short question
must not hold the request until a person acts. `channel_result` is refused while a reply of the
task waits for its answer. `channel_reply` refuses, with
`accepted: false`, a reply after the caller's `channel_result`, in a run that ended, to a message of
a person or of the caller, to a streaming message, to a member that takes no work, and over the
limit. Each refusal tells the model not to mention it, because a model wrote one in the chat. Claude
gets a refusal of `channel_result` or `channel_reply` as a failed tool call, so Claude Code asks for
an answer when the turn then ends empty (see [Providers](providers.md)). The
reply text is agent text that reaches another agent, so its assignment starts with a line that
names the sender and says it is not the user, and a reply turn only answers: it cannot use
`channel_reply`, `channel_assign`, `channel_transfer`, `channel_cancel`, the channel memory tools or
the channel management tools. The commentary of a turn that posted a reply is left out of the
transcript that models read, as for a turn that posted a result or wrote a completed answer.

The channel controls stop and cancel a run with no message that a model reads, and a change note is
not in the packet. So each packet has `stoppedTasks`: the `paused` and `cancelled` tasks of the
recent messages that the member owns, or that run under work it owns (`channelWorkOwners`). Without
it, a lead said that it still waited for a subtask that a person had cancelled.

From its own chats, an agent can make and change channels: `create_channel` and `update_channel`
(`agent/channel-agent-tools.ts`). They set the name, title, instructions, members, lead, isolated
memory and picture (an icon on a hue, or an image file that `loadAvatarFile` reads before any
write), and archive or restore. `list_channels` with `archived: true` lists the archived channels.
The change is a `save` through the command queue (`ChannelService.agentSave`), with the draft read
from the stored channel when its turn comes, and the actor id `agent:<agentId>`. A new channel's id
comes from the tool call id, so a retried call makes no second channel. Members must exist and not
be hidden, and the lead must be a member; an icon removes an image, as in the channel settings.
These changes write no `channel-change` note. Outside a channel, they need a turn of only this
computer's user's messages, in the agent's own chat or in a side thread that the person opened or
branched (no routine or messaging link): an external chat, a routine run or an agent message can
carry text from outside, and the Team API checks a team member's agent access. Inside a channel task,
they need a task whose request this computer's user wrote (`ChannelService.requestedByLocalPerson`):
the same `channelRequester` check as the channel tools, which refuses a routine run, an agent's
request and a member reply, and also a team member. There, `update_channel` does not change the
task's own channel: the channel tools change it, write the note, and keep the caller's work from
stopping. Webhook routines still need the agent's own chat.

Channel work holds only the agent that does it. Each channel has its own mailbox lane
(`channelLane(channelId)`, from `StoredMessage.channelId`), and its execution thread is a side thread
in `ConversationRuntime`. So a channel turn runs beside the agent's own chat and its messaging
deliveries, as a task turn does (#4761). It gets the side-thread guidance. It keeps Computer Use
when the agent has it on, so a channel task can drive a desktop app without a step in the own chat.
The channel turn and the own chat can then drive the screen at the same time, as two agents can. An
agent runs one turn at a time in each channel, and turns in different channels at the same time, up
to its channel turn limit (`DrainScheduler.channelTurnLimit`: the parallel thread limit
`agentTaskLimit` less the running tasks, and at least 1). The scheduler, the `busy` hook and the
`channelTurnLimit` hook of `ChannelService` all use it. At that limit the
scheduler holds the other channel lanes (`channel-turn`), the channel `busy` hook starts no further
assignment, and the waiting task shows `agent-busy` with one channel where the agent works. The
limit counts channels with an active assignment, so two channels that start at the same time do not
go over it. The work of other agents does not hold it. A task end wakes `ChannelService` through
`turn-completed`, so a freed slot starts the waiting channel. A task counts each channel turn after
the first against the same limit. So one channel turn can always
run beside full tasks, as before, and the agent runs at most the limit plus one side turn. When the provider of the
agent runs one turn at a time (`concurrentTurns: false`), nothing runs in parallel: its chat and task
turns count as busy, and `ChannelService.mayDrain` holds its main lane during an active assignment. Only declared `browser` and `workspace:<path>` resources are
serialized: the same browser, or two workspaces where one path contains the other. An empty list,
`none`, and `host` (from an earlier version) reserve nothing. An assignment keeps the resources it
started with until it ends, and a task with an active assignment starts no second owner. An update
still waits for channel work on all of the host (`hasActiveWork`). These controls do not restrict
provider process privileges.

A channel turn can use `ask_ui`, the plan card (`acknowledge_request`) and `html_render`. The
question, the card and the visual reply are copied into the channel, so each member who reads the
channel sees them and can answer. Screen capture in a channel turn always asks, also with Full
access, and the reason names the channel (`status.agent.screenCaptureChannel`). Messaging links
still refuse these tools. `history_search`, `history_read` and `start_task` stay refused in a
channel turn; `channel_history` gives the channel history.

A hidden lead does not route. When the user hides an agent, `ChannelService.releaseAgent` gives its
queued and starting assignments back to the channel. The task keeps its owner and gets a new
revision, so the work continues after restore or after a reassign. When an agent that owns waiting
channel work (`ownsWaitingWork`) reaches its usage limit, the agent moves to its backup model as for
its own chat. The model-switch marker shows in the agent chat and in each affected channel.

A one-time routine of a channel stays on this computer. The released Team API channel codec does
not accept its schedule, so desktop IPC allows it only on the local host.

Each turn receives bounded channel context: purpose, responsibilities, the current request, source
messages and replies, shared decisions, recent messages, and attachment references. A versioned
summary covers older messages, with a sequence and source IDs. Full messages remain retrievable.
The provider acceptance cursor records context delivery. Context packets remain self-contained so
provider replacement or compaction does not remove shared decisions. Unrelated server conversations
are available through paginated retrieval and are not inserted automatically. Agent memories keep
their existing meaning. A packet leaves out a member's thinking, and the commentary of a turn that
wrote a completed answer or posted a `channel_result` or a reply: the answer is what the turn says,
and the reader sees that commentary only as folded steps above it (#5296). A turn with no completed
answer keeps its commentary, because a turn that answers and then calls a tool has its answer there.
The member packet and the `channel_assign` tool say to do the assignment alone, and to assign only when
the person asks for another member or for help, or when a part clearly needs another member's role.

### How a channel keeps context

`ChannelHistory.prepare` (`src/backend/channel-history.ts`) makes the packet of each turn.

| Step | Value | Where |
| --- | --- | --- |
| Packet budget | 120,000 characters (`CONTEXT_CHARACTERS`) | `channel-history.ts` |
| Transcript part | budget / 4 (`TRANSCRIPT_SHARE`), newest first | `newest()` |
| Summary in `prepare` | when the recent messages are more than the transcript part; it keeps the newest half of that part | `summarize` |
| Summary after a turn | at 0.75 of that threshold (`AHEAD_SHARE`), in the background | `ChannelService.#summarizeAhead` |
| Assignment again at the end | when 2,000 characters or less | `REPEATED_ASSIGNMENT_CHARACTERS` |
| Provider compaction | at 80% of the context window, or before a turn whose input would fill it over 80% | `ContextCompaction` |
| `channel_history` page | 24,000 characters (`HISTORY_PAGE_CHARACTERS`); a longer message is cut at 16,000 | `boundedHistoryPage` |
| Handoff of an agent in the packet | 24,000 characters (`HANDOFF_INSTRUCTION_CHARACTERS`): 18,000 first and 6,000 last | `cutInstruction` |
| Instruction of a task this task waits for | 500 characters (`DEPENDENCY_INSTRUCTION_CHARACTERS`) | `channel-history.ts` |
| Compaction stops | after 2 compactions in a row that leave 70% or more; a `context_compaction_ineffective` notice. A session under 70% starts the count again | `ContextCompaction` |
| Compaction stops after failures | after 2 compactions in a row that fail or time out; a `context_compaction_stopped` notice. A completed compaction or a session under 80% starts the count again | `ContextCompaction` |
| Retry notice | at the 3rd provider retry; at 50% or more, a compaction before the next turn | `TurnLifecycle` |

- The packet starts with the current assignment. A short assignment comes again at the end, because
  a provider can cut a long message (#3630).
- The summary keeps the recent messages under the transcript part, so a message is in the summary
  or in the transcript. Only when the oldest recent message still streams does the summary wait,
  and the transcript then leaves out older messages with a line that tells how to read them.
- The task facts in the packet have no instruction or expected result: the assignment block gives
  them.
- The summary block is reference only. The request messages of the task are always in "Referenced
  messages", not only in the summary (#3557).
- A delta has no replies of the member that gets it: its session already has them (#3905). It has no
  fixed rules, and it has the channel facts only when they changed since the packet before it (#3380).
- A request that is the assignment is in the packet once: its transcript row refers to "Current
  assignment". A handoff of an agent over 24,000 characters is cut, with a line that gives the
  `channel_history` `messageId` and `offset` of the rest.
- `channel_history` gives a page of about 24,000 characters at most. A message over 16,000 characters
  is cut in the page and named in `cutMessages`; a read with its `messageId` and `offset` gives the
  next part.
- Before a turn, the drain gives `ContextCompaction.expectInput` the size of the message text (4
  characters a token). Attachments and images are not in this estimate. When the last usage and that
  text are over 80% of the window, the session compacts first.
- A channel with no lead summarizes with the model of the member that gets the packet.
- A change to `supersededAt` only does not reset the summary or the contexts. A text edit resets them
  (#3761).
- The summary uses the lead's provider. `backgroundModel` (`src/backend/agent/background-model.ts`)
  selects the provider's default model when its price is lower than the lead's model, as a memory
  review does. When the lead's provider or model is not available, the summary uses the model of
  another visible member (#3957).
- An isolated channel (`Channel.isolated`, off by default, in `channel_json`, so no migration) keeps
  what its members learn there (#4332). `MarionToolRouter` saves `marion.remember` of a channel turn
  as a channel memory (`channel_remember`), and refuses a `memoryId`, so a channel cannot change an
  agent memory. Agent memories still reach the channel. The packet gives `isolated: true` in the
  channel facts with a rule line, and a line when a person turns it off. A save without the field
  keeps the stored value, so a client from before it does not turn it off. The agent import archive
  (`src/main/agent-import-manifest.ts`) has no field for it, so an imported channel starts with it off.
- The folders of a channel (`Channel.folders`, at most 8 host paths, in `channel_json`, so no
  migration) let each member agent change files and run commands there (#3711). `setChannelFolderSource`
  in `src/backend/agent/workspace-sandbox.ts` feeds `effectiveAgentFolders`, which adds the folders of
  each channel that an agent is a member of to its own folders. The writable roots, the attachment
  gateway and the workspace file access use it, so the folders also apply to the agent's own chats and
  tasks. `ChannelStore` keeps the member folders in a cache. A projection or a delete clears it only
  when the folders, the member list or the archived state of a channel change, and then the member
  agents unload their loaded threads, as for an agent folder change. A row that does not decode gives
  no folders. The packet gives the folders in the channel facts with a rule line, and a line when the
  last folder is removed. `src/main/channel-folders.ts` checks a folder as the
  agent folder picker does: it refuses the app data, the Marion Agent folder, a disk root, and a folder that
  holds the shared folder or a member workspace. A save of the channel draft keeps the folders. The
  Team API channel records do not send the paths. The instance transfer and the agent import archive
  do not move them, because the paths belong to the old computer; agent folders do the same.
- The Browser setting of a channel (`Channel.browser`, in `channel_json`, so no migration) says which
  members can use the browser there (#4135): every member (absent, or `{ kind: "members" }`), one
  member (`{ kind: "member", agentId }`), or no member (`{ kind: "none" }`). `MarionToolRouter`
  refuses an `marion_browser` call of a channel thread that the setting forbids, and the answer tells
  the agent to give the browser step to the browser member with `channel_assign`. The packet gives
  `browser` in the channel facts with a rule line for each member, and a line when a person gives the
  browser to every member again. A save without the field keeps the stored value. A value that this
  version cannot read, or that names an agent that is not a member, reads as no member: the setting
  limits access, so it fails closed. A save that removes the browser member also sets no member
  (`withBrowserMember`), and no other member gets the browser in its place.
- The channel side panel has the Settings, Browser and Files panes. The Browser pane shows the tabs
  that the members' channel threads own (`ChannelSummary.threads`). A new tab opens for the browser
  member's channel thread (else the lead's, else the first member's), so that member can use it under
  the host's thread rule for tabs. When no member can use the browser, or the member has no channel
  thread yet, the pane shows only the tabs that exist. The Files pane reads the `channel` storage
  scope: the files of the channel's messages, as the chat Files pane reads one conversation. Voice and
  the side question stay in agent chats.
- After a turn, a channel starts one background summary. `prepare` waits for it only when its own
  budget needs a summary (`ChannelHistory.needsSummary`), so a turn does not summarize the same
  messages again. A deleted channel stops the summary. It does not start when it would take the
  last generation slot of `ProfileClients`: the next packet makes the summary. It uses the member's
  reasoning effort only on the member's own model.
- The log line "A channel packet was prepared." gives the size of each part (`packetParts`,
  `deltaParts`): assignment, memories, summary, referenced messages, transcript, and the count of
  kept and left-out messages. `otherCharacters` is the rest: the rules and the JSON facts. It never
  contains message text.

The channel copies the assistant rows of a member's execution thread. The first rows of a turn go
to the running assignment before it knows the turn id; a row of another turn does not. A new row
of an assignment that has ended is not copied: a turn sends its final rows before it completes, and
after a restart the provider history import can write an old turn again with new row ids. An empty
row is not copied until its first text arrives.

Task revisions prevent an old assignment from completing a corrected request. The stored request
keeps its own text and files: only its first dispatch converts the attachment drafts, and a later
dispatch of the same request sends the stored copies again. Stop pauses a task and its descendants,
interrupts active work, and sets the reason `channelTaskStopped`. The clients show Continue and
Reassign for a paused task that has a reason. A turn that ends interrupted gets the same reason. An
archive pauses work with no reason; a restore gives those tasks the stop reason. Startup gives the
stop reason to a paused task with no reason in a channel that is not archived: older versions stopped
with no reason. Reassign waits for the old assignment to finish stopping. Cancel ends a stopped or
failed task: it sets every open task of the same root to `cancelled`, interrupts active work, and
keeps the messages. A parent waits for each task that it delegated, so a cancel always ends the whole
run, and a cancelled routine run records `cancelled`. The host refuses Cancel for a task that is not
stopped or failed. The clients show Cancel without a confirmation, once for each run, and only on a
host that advertises `channel-task-cancel-v1`; a host rejects `cancel` from a peer without it. Restart
recovery checks accepted provider work before retrying. Unknown outcomes require attention.
Command, assignment, and result IDs prevent duplicate dispatch and visible results; external side
effects do not have an exactly-once guarantee.

Desktop IPC and remote desktop transports expose `channel-chats-v1` as an optional capability with
separate payload codecs. Released Team API adapters keep their existing meaning. A host advertises
the capability only when its channel service is connected. When a host does not advertise
`channel-chats-v1`, the renderer hides the channel controls in the sidebar, search and schedule. On desktop and in the web
client, a `channels-changed` event of the open channel reads the list and the page; an event of
another channel reads only the list. The six channels the reader left last keep their page, so a
visit shows it at once while the read brings it up to date; a change in such a channel drops its page.
A stopped-task card names the owner and the start of the request, so several cards differ (#5413). For a run that the assignment limit stopped, the card compares the reason with `CHANNEL_ASSIGNMENT_LIMIT_ERROR` and names the members that passed the work between them. Saved tasks and every host version keep that exact English. The mobile app still shows the English reason. The account API and Signal service add no channel storage or routing.

Mobile shows channels only on a host that advertises `channel-chats-v1`, and Delete and Restore only
with `channel-delete-v1`, and Cancel task only with `channel-task-cancel-v1`. It uses the same host channel IDs and commands. The host database stores
channel settings, members, messages, memories, routines, and read positions. Mobile keeps the channel
list and the latest 50 messages of each opened channel in its encrypted workspace copy
(`workspace-cache.ts`) and shows them after a start, before the host answers. The host list then
replaces them. Reconnect loads the host list again. `channels-changed` events refresh the list and
open channel history, with one request sequence per host and one pending refresh for an event burst.
Closing a channel retains a short message window (up to 50 messages), as single chats do,
and releases larger windows. Only open channels refresh their history. Server removal discards its cached channels and late
responses. The mobile chat list and message history use virtualized lists. Channel member selection
uses static avatar thumbnails without activity subscriptions or animation timers. Channels appear
next to agents in the same list, with up to four static member avatars that fade when the host
is offline. Channel pins share the existing pinned grid and 16-chat limit; local preferences
preserve agent pins and channel pins separately. A host with `sidebar-pins-v1` keeps both in one list
for all devices of the user (see [servers](servers.md)). Hide removes a channel from the home list and
unpins it; the shared Hidden chats sheet restores it. Channel and agent pinning use the same
measured overlay movement, with static folder artwork for channels. Agent and channel screens
use the same mobile `ChatView`, header, message list, reply gestures, composer, camera, and keyboard
motion. Their data adapters provide history, sending, and read positions; channels also provide
author labels and task actions. Channel send retries keep their operation ID and uploaded files.
A channel message shows plan cards and `ask_ui` questions as an agent chat does; it has no reactions,
because the reaction route is an agent route. A channel send is done when the host accepts its
operation: the host stores a repeated operation once. The send then reads the history of an open
channel, so the host's row replaces the phone's own; a failed read is not a failed send, and a closed
channel reads its history when it opens. A channel message that an app before channels came back
kept aside in `messages.unreadable-<time>.json` stays there.

On a host with `channel-isolation-v1`, each channel record and the draft of a `save` carry `isolated`,
the "Keep memories in this channel" setting. The channels-v1 codec drops the field, so a joined
server or the browser client shows the switch only when the host advertises the capability (#5380).
A save without the field keeps the stored value, so a phone or an older client does not turn it off.

On a host with `channel-folders-v1`, an owner or an admin reads, adds and removes the folders of a
channel through the admin routes (`/v1/admin/channels/folders`, `/add`, `/remove`, `/browse`). The
channel records do not carry the paths. A joined server, the browser client and the phone show the
Folders row of the channel settings only to an owner or an admin of a host that advertises it.

On a host with `channel-browser-v1`, each channel record and the draft of a `save` carry `browser`, in
the same way. A joined server or the browser client shows the Browser select only when the host
advertises the capability. The phone does not show the setting, and its saves do not change it. On a
host with `storage-channel-v1`, `POST /v1/storage/channel-files` answers the file rows of one channel
for the Files pane. Every member who sees the channel can read them; a hidden channel gets 404, as
`POST /v1/channels/read` does.

On a host with `channel-picture-v1`, each channel record carries its picture: `icon` and the
`marion-avatar://channel/` `imageUrl`, which names only the image version. A `save` draft can carry
`icon`; absent keeps the stored icon, and null removes it. `/v1/channels/image?channelId=` reads the
image bytes by version (`GET`), sets them (`PUT`) and removes them (`DELETE`). The phone keeps the
images beside the agent photos in its cache and edits the picture in Channel info, as the desktop
channel settings do. The browser client cannot open the host URL, so it reads the bytes of each
version into a data URL. A joined desktop changes the URL to `marion-remote-avatar://<server>/channel/<id>`,
which reads the same route. Both clients set the icon and the image as the phone does.

On a host with `channel-attention-v1`, each channel summary names the threads of its members. The
channel then shows the approvals and browser steps of those threads, and the agent's own chat does
not. An older host gives no threads: the channel shows the approvals of the members that run one of
its tasks, as before. A member with a request in the channel shows as waiting there, with the reason
of the request. The agent's own chat does not show a turn of another thread (the activity keeps the
`threadId` of its events); for a channel thread, a card under the chat names the channel and opens it. Its home row says that it waits
in that channel in place of its last message (`useWaitingChannel`).
The channel header always has the browser button. It opens the browser of the member that asks for
a browser step, else of the lead, else of the first member. In a channel with more than one member,
the agent in the browser header is a glass button with a menu that switches to the browser of any
member. The Deleted channels sheet restores a channel (`restore`) for the people who
can delete one. The phone has no local notifications of channel replies: a host sends a notification
only while the phone is away (see iPhone notifications). A tap on a notification whose thread is a
channel thread opens the channel, when the phone has the channel list of that server.

Mobile channel settings use one native sheet with a nested stack for memories and routines. The
memory and routine editors share their controls with agent settings and use channel API operations.
Channel settings have no provider or model controls because each member retains its own runtime.
No account API, Signal, IPC contract, or database migration changes are required for mobile channels.
