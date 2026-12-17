# Marion Code on the iPhone

A paired iPhone opens Marion Code from the same Code entry as the Mac. The phone sees the Builder
threads with live updates, writes and steers, answers questions, approves or refuses, stops a run,
sees diffs, and goes back with "Back to Marion Agent". The Mac keeps every credential of Marion Code.

## Parts

- `src/main/phone-access/phone-code-proxy.ts`: a second local server on `127.0.0.1` that forwards
  HTTP and WebSocket traffic from the phone to the local Marion Code server.
- `src/main/phone-access/phone-code-policy.ts`: the request target rules, the route allow-list and
  the socket frame filter.
- `src/main/phone-access/phone-code-actions.ts`: the RPC allow-list for the phone. Every RPC of the
  Marion Code server is on the allow-list, the refused list or the terminal list.
  `phone-code-actions.test.ts` reads every RPC name from the Marion Code contracts and fails when a
  name has no decision, so a new RPC must get one.
- `marion-code/apps/server/src/auth/PhoneWorkspaceGuard.ts`: in the Marion Code server, checks each
  path, `cwd` and folder of a phone request. `PhoneWorkspaceGuard.test.ts` walks the payload schema
  of every action on the phone allow-list and fails when a path-like field has no decision.
- `src/main/phone-access/tailscale-name.ts`: reads the Tailscale name again, at most once in 5 s,
  when it is not known yet (Tailscale came up after Marion Agent).
- `src/main/phone-access/phone-code-origins.ts`: the map between the phone app origin and the Marion
  Code origin.
- `src/main/phone-access/phone-code-channels.ts`: the phone versions of `marion-code:get-status`,
  `ensure-started`, `restart` and `pick-folder`. They give the proxy origin, never the token.
- `src/main/phone-access/phone-access.ts`: the `marionCode` and `marionCodeTerminal` settings, and
  Tailscale Serve for both ports.
- `marion-code/apps/web/src/lib/marionAgentHostBridge.ts`: accepts the phone app as host only on the
  same Tailscale name, over HTTPS, on another port.

## Origin separation

Marion Code gets its own HTTPS port on the tailnet name, so it is its own origin:

| | Phone app | Marion Code proxy |
| --- | --- | --- |
| Installed app, local | `127.0.0.1:8791` | `127.0.0.1:8792` |
| Installed app, tailnet | `https://<mac>.ts.net:10443` | `https://<mac>.ts.net:10445` |
| Development | random local port, `:10444` | random local port, `:10446` |

A script in Marion Code cannot read the phone app page, its storage or its socket, and the phone
app page cannot read Marion Code. The phone app CSP adds the exact Marion Code origin to
`frame-src` on the app page only. Other pages of the phone app keep their CSP. The proxy sends
`frame-ancestors <exact phone app origin>`, so no other page can frame Marion Code. Both sides of
`postMessage` check the exact origin of the other side.

Cookies are per host name, not per port, so the `marion_phone` cookie also goes to the Marion Code
port. The proxy uses that cookie to check the pairing and removes it before it forwards a request.
This is why the proxy needs no second ticket: the pairing cookie is `HttpOnly` and `SameSite=Lax`,
and the proxy also requires the exact own Origin on each upgrade and each change.

## Threat model

Attackers that the design stops:

1. **Another device on the tailnet, or a phone that is not paired.** Every HTTP request and every
   WebSocket upgrade must carry a pairing cookie that matches the current pairing key. Each message
   on an open socket checks it again. "Unpair all" makes a new key and closes every open proxy socket
   at once (close code 4001).
2. **A web page that the owner opens on the paired phone (CSRF, CSWSH).** Upgrades and requests
   that change data need an Origin that is exactly the Marion Code origin. A missing Origin, `null`,
   the phone app origin or any other origin gets 403. A cross-site `Sec-Fetch-Site` gets 403.
3. **DNS rebinding.** The Host (or `X-Forwarded-Host` from Tailscale Serve) must be exactly the
   tailnet name with the Marion Code port, or the loopback address of the proxy. Any other name or
   port gets 403. When the name is not known yet, the proxy reads it again from Tailscale (at most
   once in 5 s) and then compares it the same strict way.
4. **Open proxy and path tricks.** The target is fixed to the local Marion Code server. The proxy
   refuses absolute-form targets, `CONNECT`, `*`, `//`, `.` and `..` segments (raw or encoded),
   encoded `/`, `\`, `.` or NUL, control characters and targets over 8 KB. Server-only routes
   (`/api/auth/*` other than the session check and the socket ticket, `/oauth`, `/mcp`, and every
   other `/api` route that is not on the allow-list) get 404. The allowed routes are the socket
   `/ws`, `/api/auth/session`, `POST /api/auth/websocket-ticket`, `/.well-known/t3/environment`,
   `/api/assets/<signed token>/...` and `/api/attachments/upload/<ticket>`, plus `GET` and `HEAD`
   for the web app files. An asset URL carries a token that the server signed with its own key and
   that names the file; the phone cannot make one, and a workspace file must be inside its
   workspace root (`marion-code/apps/server/src/assets/AssetAccess.ts`, `verify` and
   `isWithinRoot`). An upload needs a ticket that the server gave for one upload.
5. **Credential theft.** The Marion Code token and its cookie stay on the Mac. The proxy adds the
   cookie to the upstream request and removes `Set-Cookie`, absolute `Location` headers and the
   upstream CSP from every answer. The phone status channels give only the proxy origin. The proxy
   sends hop-by-hop headers, `Forwarded`, `X-Forwarded-*`, `Tailscale-*` and the phone cookies to
   nobody.

6. **A forged action on an open socket.** The proxy reads every frame, text or binary, with the
   same decoder as the server (UTF-8, then JSON, one message or an array). It forwards only what it
   read, written again as JSON. It closes the socket with 1008 when it cannot read a frame, when a
   message is not a client message (`Request`, `Ack`, `Interrupt`, `Ping`, `Eof`), when a request has
   no string tag, and when a refused request has no id or is a notification. A refused request with
   an id gets a failure answer and never reaches the server. The filter is an allow-list: an RPC
   that is not on it is refused. `orchestration.dispatchCommand` is allowed only for Builder
   commands (messages, steer, stop, queue, approvals, thread state), and `thread.create` only
   without server-only fields. `orchestration.launchThread` is allowed only without `hostOptions`
   (MCP servers are commands). With the terminal off, the only way to run a command on the Mac is
   the Builder itself, with its normal approvals.
7. **A file of the Mac outside the projects.** The proxy adds `x-marion-agent-phone: 1` to every
   upstream request and socket and replaces any value that the phone sent. For a socket with this
   mark, the Marion Code server checks every path before the action runs: a `cwd` or a thread folder
   must be a known workspace (a Marion Code project, a tracked folder, a managed worktree or a
   worktree that Git lists for a project), and a file must lie inside one. The server resolves
   symlinks first (`realpath`), so `..`, an absolute path, `~` and a link out of the project are
   refused. The check is in the server, not in the proxy, because only the server knows its
   projects and worktrees, and it checks the real path just before it reads. Pictures that an agent
   shows from outside the projects show as "not available" on the phone. The phone cannot set or
   remove the mark: the proxy is its only way to the server, and the server listens on loopback
   with a key that only the Mac has.
8. **Fields that only the server sets.** Each allowed command has a list of the fields that the
   Marion Code page sends. Any other field is refused, for example `notification`,
   `guestMessageId`, `scheduledTaskId`, `senderThreadId`, `linkedSender`, `delegatedCompletion`,
   `createdAt` of a fork, `context.guest` and `createdBy` other than `user`.
9. **A phone removed while a request waits.** A start of Marion Code can take seconds. After that
   wait the proxy checks the pairing and the setting again before it sends the request or opens
   the socket.

Limits: 64 MB a request body or socket frame, 24 open sockets, 128 open requests, 20 s for request
headers, 10 minutes for a request, 10 minutes of upstream silence, 15 s for a socket handshake, a
ping each 30 s, and back-pressure at 8 MB of unsent data.

## Features on the phone

| Feature | On the phone |
| --- | --- |
| Threads, live updates, send, steer, stop, approve, refuse, questions, diffs | On |
| Terminal | Off. It is a remote shell. The owner can turn it on in Settings > Phone. When it is off, the phone shows no terminal button. |
| Native folder picker | Not shown. It is a dialog on the Mac. |
| Open in an editor, file manager or other Mac app | Refused by the proxy (`shell.*`). |
| Marion Code settings, provider settings, ACP agents, secret sources, keybindings | Refused by the proxy (`server.updateSettings` and the other `server.*` changes). |
| Pull requests, issues, source control, worktree and branch changes, project scripts, file writes | Refused by the proxy. The Builder can still do this work with its normal approvals. |
| Device tools, preview window, provider sign-in or install, MCP sign-in or MCP app tools, Mac update, peer pairing, guest share, thread handoff, scheduled tasks | Refused by the proxy. |
| Links to web pages | Open in a new Safari tab. |

Approvals use the same rules as on the Mac. The proxy never answers an approval itself.

Full access (`runtimeMode: "full-access"`) follows the rule of the normal phone page. The phone page
can turn on Full access of Marion Agent: Settings > General shows the same switch on the phone
(`src/renderer/src/features/settings/SettingsGeneralTab.tsx`), and `app:set-full-access` is a trusted
channel that the phone can call (`src/main/ipc/app-handlers.ts`, `src/main/trusted-ipc.ts`). So the
phone can also start or switch a Marion Code thread to full access.

### Path fields of allowed actions

| Action and field | Decision |
| --- | --- |
| `projects.readFile` `cwd`, `relativePath`; `projects.listEntries` `cwd`, `directoryPath` | Known root; file inside a known root |
| `projects.listIgnoredFiles`, `searchContents`, `searchEntries` `cwd` | Known root |
| `vcs.listRefs`, `refreshBranch`, `refreshStatus`, `subscribeVcsStatus`, `subscribeVcsBranch` `cwd` | Known root |
| `server.reportClientActivity` `scopes[].cwd`, `server.getProviderRuntimeModeLimits` `cwd` | Known root |
| `review.getBranchCommits` `cwd`; `review.getDiffPreview` `cwd`, `file.path`, `file.previousPath`; `review.getDiffFileContents` `cwd`, `oldPath`, `newPath` | Known root; files inside a known root |
| `assets.createUrl` `media-file` `path` | Inside a known root (relative to the thread folder), else refused |
| `assets.createUrl` `draft-workspace-file` `cwd`, `path` | Known root; file inside a known root |
| `assets.createUrl` `project-favicon` `cwd`, `github-media` `cwd` | Known root |
| `assets.createUrl` `workspace-file` `path`, `project-favicon` `path`, `github-media` `url` | The server keeps these in the thread folder, the project record or the known hosts |
| `assets.createUrl` `native-app-icon` `app-path` | Refused |
| `orchestration.getWorkflowScript` `scriptPath` | The server reads only inside the workflow folder |
| `orchestration.dispatchCommand` `thread.create` and `thread.metadata.update` `worktreePath` | Known root |
| `orchestration.launchThread` `workspaceStrategy` `worktreePath`, `repositories[].path` | Known root |
| `orchestration.launchThread` `hostOptions`, `thread.create` `initialMessage`, `message.dispatch` `defer_start`, `thread.metadata.update` `linkedPullRequest` | Refused |
| `server.listTextGeneratorModels` `config.baseUrl` | Refused |
| Message context records, attachment sources, `persistChatAttachments` `dataUrl` | Text or inline data; the server reads no file from them |
| `getWorktreeThreadIds` `worktreePath`, `expectedWorktreePath` | Compared only; nothing is read |

## Off state

When phone access is off, the proxy does not listen. When Marion Code for the iPhone is off
(Settings > Phone), every proxy request gets 404, the phone shows "Marion Code is off for the
iPhone", and nothing starts Marion Code. When the owner turns it off, open proxy sockets close.

## Proof

`bun run test:phone-marion-code` (`scripts/phone-marion-code-e2e.ts`) runs the built app with a fake
Tailscale, a fake Codex in a temporary home, the real Marion Code server and a real WebKit phone. It
writes `.marion-build/phone-marion-code-e2e/report.json` and screenshots in
`.marion-build/dev-automation/phonecode/`. Each refusal has a control request that passes with the
right cookie, Origin or Host. The test also sends `terminal.open` in a binary frame, without an id
and as unreadable text, each with a control that reaches the server when the terminal is on.
Before it starts, the test checks that the Marion Code build and the app build exist and are newer
than their sources. If not, it stops with the command to run (the Marion Code web and server build, or `bun run build`). Unit tests are in `src/main/phone-access/phone-code-proxy.test.ts`. A
Test Room room runs it with `room.script("phone-marion-code-e2e", { report: ".marion-build/phone-marion-code-e2e/report.json" })`.

Only a real iPhone can prove that Tailscale Serve sends the Host and `X-Forwarded-Host` that the
proxy expects, that Safari sends the pairing cookie to the second port, and how the keyboard and safe
areas look on a real screen.
