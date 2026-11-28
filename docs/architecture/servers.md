# Host, storage, and settings

## Storage and files

Three surfaces show what a host keeps on disk: Server Settings > Storage (scope `host`), Agent
settings > Files (scope `agent`) and the chat Files panel (scope `conversation`). They share
`src/renderer/src/features/files/storage-usage.ts`, which names the server explicitly, because Server
Settings can be open for a server that is not the selected one.

`src/backend/storage-usage.ts` owns the scan and has no Electron imports. Sent and generated files
come from the mailbox state in memory, with their chat from paged read-only queries in
`database/storage-usage-queries.ts`; a file's status comes from `lstat`, not from
`resolveAttachment`, which hashes the file. Workspaces, shared files, downloads, caches, logs and
runtimes are measured by a bounded walk: `lstat`, no symlinks followed, a stop at 100,000 entries,
and a yield between pages, because `DatabaseSync` and the walk run on the main thread. A result is
cached for 60 seconds per scope, a scan in progress is shared, and a delete, clear or agent delete
drops the cache. Lists stop at `STORAGE_LIMITS` and set `truncated`; the breakdown still counts
every byte.

A delete does not change the schema. `MailboxStore.deleteStoredFile` sets `deletedAt` on the stored
attachment, persists, and queues the file path, not the transfer folder, in the file-deletion outbox.
It keeps a path that another live record uses, and it deletes only a real path under the Transfers
folder. `resolveAttachment` then returns null, so a file card shows "File not found" and a generated image
shows its unavailable state. An older app ignores the field. Clear removes the remote-server caches and the `logs/remote`,
`logs/update`, `logs/providers`, `logs/agents` and `logs/main` files; it does not enter `logs/remote/transfers`. Runtimes are read-only.

### Routine flows

`routine-flow-stop-v1` adds `POST /v1/routine-flows/runs/stop { routineId, runId }`, which stops a run
that has not ended and answers `{}`. The member needs manage access to each agent of the routine and
of the run's steps, and every one of them must be visible.

### Workflows

A client shows a workflow with a node kind or a port type that it does not know as read-only
(`needsNewerApp`), and keeps the node when it saves.

One registry (`packages/contracts/src/ipc-workflow-nodes.ts`) lists the fields of each node kind:
which fields the host reads at run time, which take `{{name}}` values, the values that a field can
have, the values that need an admin, and the fields that hold an ID. A client also shows a workflow
as read-only when a field has a value that is not in the registry. The host asks for an admin when a
trigger type or an output target is not in the registry. The agent `edit_workflow` tool refuses a
value that is not in the registry. To add a node kind or a value, add it to the registry and keep
every released value.

Format 2 adds the output `message` and `{{name}}` in the output title, labels and person. A host of
format 1 sends the input and keeps `{{...}}` text as it is, so a client shows the message field only
when `hostFormat` is 2 or higher, or when the field already has a value.

Format 3 adds the built-in fields of schedule, GitHub, Discord, Telegram and Slack triggers. A graph
is format 3 when a step after the trigger reads one of these names in `{{name}}` or in a check, and no
step declares that name. A host of format 2 does not give these fields, so the editor offers them,
and checks names against them, only when `hostFormat` is 3 or higher (`WorkflowAnswerScope`).

An `marion.workflow` file holds one workflow (`packages/contracts/src/ipc-workflow-file.ts`). It has
`format`, the file `version`, the `graphFormat` of the graph, the `minAppVersion` (the version of the
app that wrote it), the title, the graph, `references`, `links` and `assets`. The id fields of the
node registry (`workflowIdFields`) decide what changes. An agent or a channel id becomes a key such as
`agent-1`, and `references` gives its name (and the agent title). A connection and its place are
cleared, and `links` names each step that needs a new link. A media account is cleared. A schedule
with no timezone gets the timezone of the host. An asset file id becomes a key such as `file-1`, and
`assets` holds the bytes as base64, at most `ATTACHMENT_LIMITS.fileBytes` for each file and
`ATTACHMENT_LIMITS.totalBytes` for all. Export refuses a file with a secret in a text field and lists
the fields; the host gives the secret test. Decode refuses an id of a host, a key with no reference,
and asset data that is not base64. It gives "update required", with the names of the steps that it
does not know, for a newer file version, a newer graph format, an unknown property or an unknown step
value. Import maps each reference to a local agent or channel (`matchWorkflowFileReferences` matches
a name, and the title when two agents have that name), and uploads the asset bytes again before it
writes the new file ids (`workflowFromFile`).

A v2 video model can also have `inputs`, the files that it takes (`frames`, `references`, `videos`,
`audios`), and `modes`, a list of `{ value, inputs }` for the values of its `mode` setting. The client
shows only the input ports of the chosen mode; with no mode, the host chooses it from the inputs. A
video step has one `file` input port for its video and audio references: the host gives each file its
role from its type (`video/*` or `audio/*`) and refuses another type. The v1 catalog leaves out `inputs`
and `modes`.

### UI blocks

The `ask_ui` tool gives agents only the `confirm` block, to approve an action or a draft; a question
with options goes to `ask_user`. The contract and every client keep `choice` and `form`: Marion Agent
builds forms itself, such as the API key and Vault cards, and older messages hold both.

### Browser control and page state

`browser-user-control-v1` lets any member who can see a tab take it from its agent and give it back:
`POST /v1/browser/user-control` (state), `/take` and `/release`, each with `{ tabId }` except the
state, and each answering with the held tab ids. While a person holds a tab, the owning agent's
browser tool calls on it wait until the release. The host refuses a take while a secret request is
active on the tab, and releases the holds of a session when it ends. Each change sends
`browser-user-control-changed { tabIds }`.

`browser-page-state-v1` adds `POST /v1/browser/page-state` (empty body) and `POST /v1/browser/stop`
(`{ tabId }`). Both answer with `{ tabs: [{ tabId, canGoBack, canGoForward }] }`, and each change
sends `browser-page-state-changed` with the same list. A stop ends the load at once, before the
queued tab operations, and a stop of a tab that does not load changes nothing.

### Host settings

Cursor uses a `link` sign-in: the host runs `cursor-agent login` with `NO_OPEN_BROWSER=1`, which
prints the sign-in page and waits until the page signs the CLI in, so the owner only opens the page.
Cline uses a device code: the host runs `cline auth -p cline`, which prints the code before its page.
The parser accepts a link only after its line ends, because a chunk can stop inside one.

The server timezone setting is kept in `marion-server-timezone-v1.json` (`null` is
automatic, the system zone of the host). When an agent creates a routine, the zone comes from the tool
call first, then from the sender's last message in that turn, then from this setting. The sender's
zone stays in memory only, so after a restart a queued message uses the server timezone. Agent import
and instance transfer use it in place of the system zone. A change does not move existing routines.
On a server, main sets `TZ` to the chosen zone before the app is ready (`applyServerTimezone`),
because Chromium reads the zone of its pages only when a renderer starts: the agent browser, the
agent processes and main use it after the next restart (#8935). "Automatic" still shows and uses the
zone of the computer from before that change.

The turn limits of the host are kept in `marion-host-turn-limits-v1.json`.
`turnLimit` is the most turns that run at the same time on the host; `null` is automatic: 2, 8 or 16 by
the memory of a server, no limit on a desktop computer. `automaticTurnLimit` gives that value. A chosen
value can be above it; low memory still holds a new turn. `agentTaskLimit` is the task limit of an
agent with no limit of its own; `null` is `defaultAgentTaskLimit` (4). A save starts the turns that a
higher limit lets start. `marion status` shows the limit that runs.

Settings > Models reads every model that one provider lists, and sets which of them the model picker
shows. The file `marion-model-visibility-v1.json` keeps, for each provider, only the
models that the owner turned off (`hidden`); the picker leaves them out. Every other model shows, so a
new release shows after the owner edits the list too. The default below puts a model in the main list
or under Older models; the owner cannot move a model between them. `shown: null` on the update route
resets a provider, and the settings route's `changed` tells the Models section to offer the reset. A
choice for a model that the provider does not list now stays in the file.

A model that the owner turned off stays in the model list while an agent uses it, as its model, its
next or return model, or a backup model. The host marks it `kept`: the picker then shows it only where
it is the value, such as the picker of the agent that uses it (#12582).

The main list uses the models.dev copy in OpenCode's cache. When a provider lists 12 models or fewer,
it folds only a model that the list has a newer model of the same family for, such as `claude-opus-5`
next to `claude-opus-5-5`. A longer list shows, for each service, such as `anthropic` or
`openrouter`, the newest model of each of the newest model families (12 families in total, and at
least 4 for each service). A family more than 120 days older than the newest family of its service
is a past generation and goes under the fold. It skips deprecated models, models that do not write text,
and models with no tool calls. OpenCode ids are models.dev keys (`openai/gpt-6.1-sol`); Hermes ids
put a `:` after the service (`nous:openai/gpt-6.1-sol`). For a service that models.dev does not list,
such as `nous` or `openai-codex`, the model name finds the release, with a dot read as a dash. A
variant suffix, such as Kimi's `,thinking`, gets the release of its model. A model that models.dev
does not have is in the main list only when no model of its service is in models.dev, as with a
custom endpoint. So a `-fast` or `-flex` service tier goes under the fold.
